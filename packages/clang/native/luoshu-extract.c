/*
 * luoshu-extract — libclang 前端抽取器
 *
 * 目标：替代 `clang -ast-dump=json`（内核单文件即 1.6GB，导致 Node OOM）。
 * 用 libclang C API 只抽取「项目根目录下」的符号与调用边，跳过系统/内核头，
 * 输出与 packages/clang/src/ast-parse.ts 相同的 PartialIndex JSON。
 *
 * 用法：luoshu-extract --project-root <dir> <source-file> -- <flags...>
 *
 * 注：libclang 把 CallExpr / CXXMemberCallExpr / CXXConstructExpr 统一映射为
 * CXCursor_CallExpr（无独立 CXXMemberCallExpr/CXXConstructExpr 枚举）；
 * `new X(...)` 为 CXCursor_CXXNewExpr。虚调用判定来自被引用 callee 是否
 * CXXMethod 且 clang_CXXMethod_isVirtual 为真。
 */
#include <clang-c/Index.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <limits.h>
#include <unistd.h>

/* ---------------- 动态字符串向量 ---------------- */
typedef struct {
    char **items;
    size_t len;
    size_t cap;
} StrVec;

static void sv_push(StrVec *v, const char *s) {
    if (v->len == v->cap) {
        v->cap = v->cap ? v->cap * 2 : 64;
        v->items = realloc(v->items, v->cap * sizeof(char *));
    }
    v->items[v->len++] = strdup(s ? s : "");
}

static void sv_free(StrVec *v) {
    for (size_t i = 0; i < v->len; i++) free(v->items[i]);
    free(v->items);
}

/* ---------------- 符号 ---------------- */
typedef struct {
    char *usr, *name, *qualifiedName, *kind, *file, *linkage, *mangledName,
         *typeText, *storageClass, *signature, *parentUsr;
    unsigned line, col, endLine, endCol;
    int isDefinition, isImplicit, isConst, isVirtual, isPureVirtual, isStaticMethod;
    int isExternal; /* 项目外符号（系统/内核/第三方 API），仅为消除悬空边而合成 */
} Sym;

static Sym *syms = NULL;
static size_t nsyms = 0, csyms = 0;

static Sym *new_sym(void) {
    if (nsyms == csyms) {
        csyms = csyms ? csyms * 2 : 256;
        syms = realloc(syms, csyms * sizeof(Sym));
    }
    Sym *s = &syms[nsyms++];
    memset(s, 0, sizeof(Sym));
    return s;
}

static Sym *find_sym_by_usr(const char *usr) {
    for (size_t i = 0; i < nsyms; i++)
        if (strcmp(syms[i].usr, usr) == 0) return &syms[i];
    return NULL;
}

static int sym_is_function(const Sym *s) {
    return s->kind &&
           (strcmp(s->kind, "Function") == 0 || strcmp(s->kind, "Method") == 0 ||
            strcmp(s->kind, "Constructor") == 0 || strcmp(s->kind, "Destructor") == 0);
}

/* ---------------- 调用边 ---------------- */
typedef struct {
    char *callerUsr, *calleeUsr, *kind;
    char *file;
    unsigned line, col;
} Edge;

static Edge *edges = NULL;
static size_t nedges = 0, cedges = 0;

static Edge *new_edge(void) {
    if (nedges == cedges) {
        cedges = cedges ? cedges * 2 : 256;
        edges = realloc(edges, cedges * sizeof(Edge));
    }
    Edge *e = &edges[nedges++];
    memset(e, 0, sizeof(Edge));
    return e;
}

/* ---------------- 未解析调用点（C-01） ---------------- */
typedef struct {
    char *siteFile, *callerUsr, *calleeRaw, *reason, *tuFile;
    unsigned siteLine, siteCol;
} Unresolved;

static Unresolved *unresolveds = NULL;
static size_t nunresolveds = 0, cunresolveds = 0;

static Unresolved *new_unresolved(void) {
    if (nunresolveds == cunresolveds) {
        cunresolveds = cunresolveds ? cunresolveds * 2 : 256;
        unresolveds = realloc(unresolveds, cunresolveds * sizeof(Unresolved));
    }
    Unresolved *u = &unresolveds[nunresolveds++];
    memset(u, 0, sizeof(Unresolved));
    return u;
}

/* ---------------- 实参↔形参绑定（C-02） ---------------- */
typedef struct {
    char *callerUsr, *calleeUsr, *callFile, *formalUsr;
    char argExpr[160];
    char *mapping; /* positional | vararg | default | indirect */
    unsigned callLine, callCol, argIndex, formalIndex;
    int hasFormal;
} Binding;

static Binding *bindings = NULL;
static size_t nbindings = 0, cbindings = 0;

static Binding *new_binding(void) {
    if (nbindings == cbindings) {
        cbindings = cbindings ? cbindings * 2 : 256;
        bindings = realloc(bindings, cbindings * sizeof(Binding));
    }
    Binding *b = &bindings[nbindings++];
    memset(b, 0, sizeof(Binding));
    return b;
}

/* ---------------- 继承边 ---------------- */
typedef struct {
    char *derivedUsr, *baseUsr, *access;
    int isVirtual;
} Inherit;

static Inherit *inherits = NULL;
static size_t ninherits = 0, cinherits = 0;

static Inherit *new_inherit(void) {
    if (ninherits == cinherits) {
        cinherits = cinherits ? cinherits * 2 : 64;
        inherits = realloc(inherits, cinherits * sizeof(Inherit));
    }
    Inherit *ih = &inherits[ninherits++];
    memset(ih, 0, sizeof(Inherit));
    return ih;
}

/* ---------------- 函数源范围（用于稳健的 caller 归属） ----------------
 * 现象：函数体内若出现函数局部 extern 声明（如 BUILD_BUG_ON 展开出的
 * `__compiletime_assert_2001`），libclang 的 clang_getCursorSemanticParent
 * 会把紧随其后的语句的语义父错误地解析为该 extern FunctionDecl，而非真正的
 * 外层函数。因此改用「源码范围包含」判定 caller：记录每个函数定义的字节
 * 范围 [startOff,endOff]，调用点按文件+偏移命中最小（最内层）范围。 */
typedef struct {
    char *usr;
    char *file;
    unsigned startOff, endOff;
} FnExtent;

static FnExtent *fn_extents = NULL;
static size_t nfn_extents = 0, cfn_extents = 0;

static void record_fn_extent(const char *usr, const char *file,
                             unsigned startOff, unsigned endOff) {
    if (nfn_extents == cfn_extents) {
        cfn_extents = cfn_extents ? cfn_extents * 2 : 256;
        fn_extents = realloc(fn_extents, cfn_extents * sizeof(FnExtent));
    }
    fn_extents[nfn_extents].usr = strdup(usr);
    fn_extents[nfn_extents].file = strdup(file);
    fn_extents[nfn_extents].startOff = startOff;
    fn_extents[nfn_extents].endOff = endOff;
    nfn_extents++;
}

static char *resolve_caller_by_extent(const char *file, unsigned off) {
    char *best = NULL;
    unsigned best_start = 0, best_end = UINT_MAX;
    for (size_t i = 0; i < nfn_extents; i++) {
        if (strcmp(fn_extents[i].file, file) != 0) continue;
        if (off >= fn_extents[i].startOff && off <= fn_extents[i].endOff) {
            unsigned len = fn_extents[i].endOff - fn_extents[i].startOff;
            if (len < (best_end - best_start)) {
                best = fn_extents[i].usr;
                best_start = fn_extents[i].startOff;
                best_end = fn_extents[i].endOff;
            }
        }
    }
    return best;
}

/* 宏/编译器生成的魔术符号噪声（BUILD_BUG_ON 的 __compiletime_assert_*、
 * module_init/module_param 的 __UNIQUE_ID_*），不进图谱 */
static int is_noise_name(const char *name) {
    if (!name) return 0;
    return strncmp(name, "__compiletime_assert_", 21) == 0 ||
           strncmp(name, "__UNIQUE_ID_", 12) == 0;
}

/* ---------------- 工具 ---------------- */
static char project_root[PATH_MAX];
static size_t project_root_len = 0;
static char cwd[PATH_MAX];

static int path_is_absolute(const char *p) {
    return p[0] == '/' || (p[0] && p[1] == ':');
}

/* 词法规范化 . 与 ..（不要求文件存在） */
static void normalize_path(const char *in, char *out) {
    char abs[PATH_MAX];
    if (path_is_absolute(in)) {
        snprintf(abs, sizeof(abs), "%s", in);
    } else {
        snprintf(abs, sizeof(abs), "%s/%s", cwd, in);
    }
    /* 简单词法折叠：用 realpath 若成功，否则原样 */
    char rp[PATH_MAX];
    if (realpath(abs, rp)) {
        snprintf(out, PATH_MAX, "%s", rp);
    } else {
        snprintf(out, PATH_MAX, "%s", abs);
    }
}

static char *xstr(CXString s) {
    const char *c = clang_getCString(s);
    char *r = strdup(c ? c : "");
    clang_disposeString(s);
    return r;
}

static char *usr_of(CXCursor c) {
    return xstr(clang_getCursorUSR(c));
}

static int is_project_file(const char *file) {
    if (!file || !project_root_len) return 0;
    char norm[PATH_MAX];
    normalize_path(file, norm);
    if (strncmp(norm, project_root, project_root_len) != 0) return 0;
    char next = norm[project_root_len];
    return next == '/' || next == '\\' || next == '\0';
}

static int loc_of(CXCursor c, char **file, unsigned *line, unsigned *col) {
    CXSourceLocation loc = clang_getCursorLocation(c);
    CXFile f = NULL;
    unsigned l = 0, co = 0, off = 0;
    clang_getExpansionLocation(loc, &f, &l, &co, &off);
    if (!f) return 0;
    *file = xstr(clang_getFileName(f));
    *line = l ? l : 1;
    *col = co ? co : 1;
    return 1;
}

static int loc_of_off(CXCursor c, char **file, unsigned *line, unsigned *col,
                      unsigned *off) {
    CXSourceLocation loc = clang_getCursorLocation(c);
    CXFile f = NULL;
    unsigned l = 0, co = 0, o = 0;
    clang_getExpansionLocation(loc, &f, &l, &co, &o);
    if (!f) return 0;
    *file = xstr(clang_getFileName(f));
    *line = l ? l : 1;
    *col = co ? co : 1;
    *off = o;
    return 1;
}

static void loc_end(CXCursor c, unsigned *line, unsigned *col) {
    CXSourceRange r = clang_getCursorExtent(c);
    CXSourceLocation end = clang_getRangeEnd(r);
    CXFile f = NULL;
    unsigned l = 0, co = 0, off = 0;
    clang_getExpansionLocation(end, &f, &l, &co, &off);
    *line = l ? l : 1;
    *col = co ? co : 1;
}

static const char *linkage_str(enum CXLinkageKind k) {
    switch (k) {
        case CXLinkage_External: return "external";
        case CXLinkage_Internal: return "internal";
        case CXLinkage_NoLinkage: return "none";
        default: return "external";
    }
}

static const char *kind_str(enum CXCursorKind k) {
    switch (k) {
        case CXCursor_FunctionDecl: return "Function";
        case CXCursor_CXXMethod: return "Method";
        case CXCursor_Constructor: return "Constructor";
        case CXCursor_Destructor: return "Destructor";
        case CXCursor_ConversionFunction: return "Method";
        case CXCursor_VarDecl: return "Variable";
        case CXCursor_FieldDecl: return "Field";
        case CXCursor_ParmDecl: return "Parameter";
        case CXCursor_StructDecl: return "Struct";
        case CXCursor_UnionDecl: return "Union";
        case CXCursor_ClassDecl: return "Class";
        case CXCursor_EnumDecl: return "Enum";
        case CXCursor_EnumConstantDecl: return "EnumConstant";
        case CXCursor_TypedefDecl: return "Typedef";
        case CXCursor_Namespace: return "Namespace";
        default: return NULL;
    }
}

static int is_decl_kind(enum CXCursorKind k) {
    return k == CXCursor_FunctionDecl || k == CXCursor_CXXMethod ||
           k == CXCursor_Constructor || k == CXCursor_Destructor ||
           k == CXCursor_ConversionFunction || k == CXCursor_VarDecl ||
           k == CXCursor_FieldDecl || k == CXCursor_ParmDecl ||
           k == CXCursor_StructDecl || k == CXCursor_UnionDecl ||
           k == CXCursor_ClassDecl || k == CXCursor_EnumDecl ||
           k == CXCursor_EnumConstantDecl || k == CXCursor_TypedefDecl ||
           k == CXCursor_Namespace;
}

static int is_function_kind(enum CXCursorKind k) {
    return k == CXCursor_FunctionDecl || k == CXCursor_CXXMethod ||
           k == CXCursor_Constructor || k == CXCursor_Destructor ||
           k == CXCursor_ConversionFunction;
}

/* 全限定名：沿语义父链收集 namespace/class 名（从外到内拼接） */
static char *qualified_name(CXCursor c) {
    /* 先收集祖先（内->外），再反转 */
    StrVec parts = {0};
    CXCursor tmp = c;
    while (1) {
        CXCursor p = clang_getCursorSemanticParent(tmp);
        if (clang_Cursor_isNull(p)) break;
        enum CXCursorKind pk = clang_getCursorKind(p);
        if (pk == CXCursor_Namespace || pk == CXCursor_StructDecl ||
            pk == CXCursor_ClassDecl || pk == CXCursor_UnionDecl) {
            char *pn = xstr(clang_getCursorSpelling(p));
            if (pn[0]) sv_push(&parts, pn);
            free(pn);
        }
        tmp = p;
    }
    char *self = xstr(clang_getCursorSpelling(c));
    size_t n = parts.len;
    size_t total = strlen(self) + 1;
    for (size_t i = 0; i < n; i++) total += strlen(parts.items[i]) + 2;
    char *out = malloc(total);
    out[0] = '\0';
    for (size_t i = n; i-- > 0;) {
        strcat(out, parts.items[i]);
        strcat(out, "::");
    }
    strcat(out, self);
    free(self);
    sv_free(&parts);
    return out;
}

/* 父类 USR（方法/字段的所属类），非类成员返回 NULL */
static char *parent_usr_of(CXCursor c) {
    CXCursor p = clang_getCursorSemanticParent(c);
    if (clang_Cursor_isNull(p)) return NULL;
    enum CXCursorKind pk = clang_getCursorKind(p);
    if (pk == CXCursor_StructDecl || pk == CXCursor_ClassDecl || pk == CXCursor_UnionDecl)
        return usr_of(p);
    return NULL;
}

/* 为「被引用但未被遍历」的函数类光标合成符号（如模板实例化 maximum<int>）。
 * 仅当光标位置在项目根目录内才合成，避免把 printf 等系统函数拉入图谱。 */
static int build_function_sym(CXCursor c) {
    char *file = NULL;
    unsigned line, col;
    if (!loc_of(c, &file, &line, &col)) return 0;
    if (!is_project_file(file)) {
        free(file);
        return 0;
    }

    char *u = usr_of(c);
    if (find_sym_by_usr(u)) {
        free(u);
        free(file);
        return 0;
    }

    char *nm = xstr(clang_getCursorSpelling(c));
    if (is_noise_name(nm)) {
        free(nm);
        free(u);
        free(file);
        return 0;
    }

    Sym *s = new_sym();
    s->usr = u;
    s->name = nm;
    s->qualifiedName = qualified_name(c);
    s->kind = strdup(kind_str(clang_getCursorKind(c)));
    s->file = file; /* 接管所有权 */
    s->line = line;
    s->col = col;
    loc_end(c, &s->endLine, &s->endCol);
    s->linkage = strdup(linkage_str(clang_getCursorLinkage(c)));

    CXString m = clang_Cursor_getMangling(c);
    const char *mc = clang_getCString(m);
    if (mc && mc[0]) s->mangledName = strdup(mc);
    clang_disposeString(m);

    s->isDefinition = clang_isCursorDefinition(c) != 0;
    s->typeText = xstr(clang_getTypeSpelling(clang_getCursorType(c)));
    s->isConst = clang_isConstQualifiedType(clang_getCursorType(c)) != 0;

    enum CX_StorageClass sc = clang_Cursor_getStorageClass(c);
    if (sc == CX_SC_Static) s->storageClass = strdup("static");

    if (clang_getCursorKind(c) == CXCursor_CXXMethod) {
        s->isVirtual = clang_CXXMethod_isVirtual(c) != 0;
        s->isPureVirtual = clang_CXXMethod_isPureVirtual(c) != 0;
        s->isStaticMethod = clang_CXXMethod_isStatic(c) != 0;
    }
    s->parentUsr = parent_usr_of(c);

    size_t sn = strlen(s->name) + (s->typeText ? strlen(s->typeText) : 0) + 2;
    s->signature = malloc(sn);
    snprintf(s->signature, sn, "%s|%s", s->name, s->typeText ? s->typeText : "");
    return 1;
}

/* 为项目外的被调函数（系统/内核/第三方库 API）合成轻量外部符号。
 * 目的：消除悬空调用边 —— 抽取器只把项目根目录内的声明收进 symbols，
 * 但调用点（项目内）可能引用系统头里的函数（如 include/linux/refcount.h
 * 的 refcount_read），若不入图则查询端无法解析、静默丢弃该边。 */
static int synthesize_external_sym(CXCursor c) {
    char *u = usr_of(c);
    if (!u || !u[0]) {
        free(u);
        return 0;
    }
    if (find_sym_by_usr(u)) {
        free(u);
        return 0;
    }
    char *nm = xstr(clang_getCursorSpelling(c));
    if (!nm || !nm[0] || is_noise_name(nm)) {
        free(nm);
        free(u);
        return 0;
    }
    const char *ks = kind_str(clang_getCursorKind(c));
    if (!ks) {
        free(nm);
        free(u);
        return 0;
    }
    Sym *s = new_sym();
    s->usr = u;
    s->name = nm;
    s->qualifiedName = qualified_name(c);
    s->kind = strdup(ks);
    char *file = NULL;
    unsigned line = 0, col = 0;
    if (!loc_of(c, &file, &line, &col)) {
        file = strdup("<external>");
        line = 1;
        col = 1;
    }
    s->file = file;
    s->line = line;
    s->col = col;
    loc_end(c, &s->endLine, &s->endCol);
    s->linkage = strdup(linkage_str(clang_getCursorLinkage(c)));
    s->isDefinition = clang_isCursorDefinition(c) != 0;
    s->typeText = xstr(clang_getTypeSpelling(clang_getCursorType(c)));
    s->isExternal = 1;
    size_t sn = strlen(s->name) + (s->typeText ? strlen(s->typeText) : 0) + 2;
    s->signature = malloc(sn);
    snprintf(s->signature, sn, "%s|%s", s->name, s->typeText ? s->typeText : "");
    return 1;
}

/* ---------------- C-01/C-02 辅助 ---------------- */
static CXTranslationUnit g_tu = NULL;
static char *g_tu_file = NULL;

/* 符号的作用域父：函数成员(Parameter/LocalVariable)→函数；类成员→类。 */
static char *scope_parent_usr(CXCursor c) {
    CXCursor p = clang_getCursorSemanticParent(c);
    if (clang_Cursor_isNull(p)) return NULL;
    enum CXCursorKind pk = clang_getCursorKind(p);
    if (is_function_kind(pk)) return usr_of(p);
    if (pk == CXCursor_StructDecl || pk == CXCursor_ClassDecl || pk == CXCursor_UnionDecl)
        return usr_of(p);
    /* 函数指针 typedef 里的形参：作用域父是 typedef 本身 */
    if (pk == CXCursor_TypedefDecl) return usr_of(p);
    /* 函数模板里的形参：作用域父是 FunctionTemplateDecl */
    if (pk == CXCursor_FunctionTemplate) return usr_of(p);
    /* 语义父是 TU 的形参（函数类型 typedef 成员）：退回词法父 */
    if (pk == CXCursor_TranslationUnit) {
        CXCursor lp = clang_getCursorLexicalParent(c);
        enum CXCursorKind lk = clang_getCursorKind(lp);
        if (lk == CXCursor_TypedefDecl || is_function_kind(lk)) return usr_of(lp);
    }
    return NULL;
}

/* 声明的作用域父：优先类成员，其次命名空间（与 ast-parse 侧同一口径）。 */
static char *decl_parent_usr(CXCursor c) {
    char *p = parent_usr_of(c);
    if (p) return p;
    CXCursor sp = clang_getCursorSemanticParent(c);
    if (!clang_Cursor_isNull(sp) && clang_getCursorKind(sp) == CXCursor_Namespace)
        return usr_of(sp);
    return NULL;
}

/* 从 TU 源码取实参表达式文本（压缩空白、截断 120 字符）。 */
static void arg_text(CXCursor arg, char *out, size_t cap) {
    out[0] = '\0';
    if (!g_tu) {
        snprintf(out, cap, "<arg>");
        return;
    }
    CXSourceRange r = clang_getCursorExtent(arg);
    CXFile sf = NULL, ef = NULL;
    unsigned so = 0, eo = 0;
    clang_getExpansionLocation(clang_getRangeStart(r), &sf, NULL, NULL, &so);
    clang_getExpansionLocation(clang_getRangeEnd(r), &ef, NULL, NULL, &eo);
    if (!sf || sf != ef) {
        snprintf(out, cap, "<arg>");
        return;
    }
    size_t n = 0;
    const char *content = clang_getFileContents(g_tu, sf, &n);
    if (!content || eo > n || so >= eo) {
        snprintf(out, cap, "<arg>");
        return;
    }
    size_t o = 0;
    int last_space = 0;
    for (unsigned i = so; i < eo && o + 1 < cap; i++) {
        unsigned char ch = (unsigned char)content[i];
        if (ch == '\n' || ch == '\r' || ch == '\t' || ch == ' ') {
            if (!last_space && o > 0) {
                out[o++] = ' ';
                last_space = 1;
            }
            continue;
        }
        out[o++] = (char)ch;
        last_space = 0;
    }
    out[o] = '\0';
    if (o == 0) snprintf(out, cap, "<arg>");
}

typedef struct {
    CXCursor first;
    int found;
} FirstChild;

static enum CXChildVisitResult first_child_cb(CXCursor c, CXCursor parent, CXClientData d) {
    (void)parent;
    FirstChild *fc = (FirstChild *)d;
    fc->first = c;
    fc->found = 1;
    return CXChildVisit_Break;
}

/* 构造调用：在类声明子节点里找参数个数匹配的构造函数。 */
typedef struct {
    int want;
    char *usr;
    CXCursor cursor;
    int found;
} CtorPick;

static enum CXChildVisitResult ctor_cb(CXCursor c, CXCursor parent, CXClientData d) {
    (void)parent;
    CtorPick *p = (CtorPick *)d;
    if (clang_getCursorKind(c) != CXCursor_Constructor) return CXChildVisit_Recurse;
    int n = clang_Cursor_getNumArguments(c);
    if (!p->found) {
        p->usr = usr_of(c);
        p->cursor = c;
        p->found = 1;
    }
    if (p->want >= 0 && n == p->want) {
        free(p->usr);
        p->usr = usr_of(c);
        p->cursor = c;
        return CXChildVisit_Break;
    }
    return CXChildVisit_Recurse;
}

static int pick_constructor(CXCursor cls, CXCursor call, char **outUsr, CXCursor *outCursor) {
    CtorPick p;
    memset(&p, 0, sizeof(p));
    p.want = clang_Cursor_getNumArguments(call);
    clang_visitChildren(cls, ctor_cb, &p);
    if (!p.found) return 0;
    *outUsr = p.usr;
    *outCursor = p.cursor;
    return 1;
}

/* 剥掉 Paren/隐式转换/未暴露表达式，拿到真正的被调表达式（分类用）。 */
static CXCursor unwrap_expr(CXCursor c) {
    for (int i = 0; i < 8; i++) {
        enum CXCursorKind k = clang_getCursorKind(c);
        if (k != CXCursor_UnexposedExpr && k != CXCursor_ParenExpr &&
            k != CXCursor_CStyleCastExpr)
            break;
        FirstChild fc;
        fc.found = 0;
        clang_visitChildren(c, first_child_cb, &fc);
        if (!fc.found) break;
        c = fc.first;
    }
    return c;
}

/* 间接调用原因分类：按被调表达式的形态归类（C-01 六类之一）。 */
static const char *classify_indirect(CXCursor call, char **raw) {
    FirstChild fc;
    fc.found = 0;
    clang_visitChildren(call, first_child_cb, &fc);
    if (!fc.found) {
        *raw = strdup("<indirect>");
        return "ambiguous-name";
    }
    CXCursor child = unwrap_expr(fc.first);
    enum CXCursorKind ck = clang_getCursorKind(child);
    char *sp = xstr(clang_getCursorSpelling(child));
    if (sp[0]) {
        *raw = sp;
    } else {
        free(sp);
        *raw = strdup(qualified_name(child));
    }
    switch (ck) {
        case CXCursor_ArraySubscriptExpr:
            return "array-of-fnptr";
        case CXCursor_MemberRefExpr:
        case CXCursor_FieldDecl:
            return "ptr-field";
        case CXCursor_DeclRefExpr: {
            CXCursor ref = clang_getCursorReferenced(child);
            enum CXCursorKind rk = clang_getCursorKind(ref);
            if (rk == CXCursor_ParmDecl || rk == CXCursor_VarDecl) return "ptr-field";
            return "ambiguous-name";
        }
        default:
            return "ambiguous-name";
    }
}

static void record_unresolved(const char *callerUsr, const char *calleeRaw,
                              const char *reason, char *file, unsigned line, unsigned col) {
    Unresolved *u = new_unresolved();
    u->siteFile = strdup(file);
    u->siteLine = line;
    u->siteCol = col;
    u->callerUsr = callerUsr ? strdup(callerUsr) : NULL;
    u->calleeRaw = calleeRaw ? strdup(calleeRaw) : NULL;
    u->reason = strdup(reason);
    u->tuFile = strdup(g_tu_file ? g_tu_file : file);
}

/* 记录某次调用的实参↔形参绑定；形参含默认值/可变参数时补位。 */
static void record_bindings(const char *caller, const char *callee, CXCursor calleeCursor,
                            CXCursor callExpr, char *file, unsigned line, unsigned col) {
    if (clang_Cursor_isNull(calleeCursor)) return;
    int ncallargs = clang_Cursor_getNumArguments(callExpr);
    int nparams = clang_Cursor_getNumArguments(calleeCursor);
    if (ncallargs <= 0 || nparams == 0) return;
    char *typeSp = xstr(clang_getTypeSpelling(clang_getCursorType(calleeCursor)));
    int variadic = typeSp && strstr(typeSp, "...") != NULL;
    free(typeSp);
    for (int i = 0; i < ncallargs; i++) {
        CXCursor arg = clang_Cursor_getArgument(callExpr, i);
        if (clang_Cursor_isNull(arg)) continue;
        Binding *b = new_binding();
        b->callerUsr = strdup(caller);
        b->calleeUsr = strdup(callee);
        b->callFile = strdup(file);
        b->callLine = line;
        b->callCol = col;
        b->argIndex = (unsigned)i;
        arg_text(arg, b->argExpr, sizeof(b->argExpr));
        if (nparams > 0 && i < nparams) {
            CXCursor formal = clang_Cursor_getArgument(calleeCursor, i);
            if (!clang_Cursor_isNull(formal)) {
                b->formalUsr = usr_of(formal);
                b->hasFormal = 1;
            }
            b->formalIndex = (unsigned)i;
            b->mapping = strdup("positional");
        } else if (variadic) {
            b->mapping = strdup("vararg");
        } else {
            b->mapping = strdup("positional");
        }
    }
    /* 未传的形参：默认参数（仅当本次至少传了一个实参，避免无实参调用刷屏） */
    if (ncallargs > 0 && nparams > 0) {
        for (int i = ncallargs; i < nparams; i++) {
            CXCursor formal = clang_Cursor_getArgument(calleeCursor, i);
            if (clang_Cursor_isNull(formal)) continue;
            Binding *b = new_binding();
            b->callerUsr = strdup(caller);
            b->calleeUsr = strdup(callee);
            b->callFile = strdup(file);
            b->callLine = line;
            b->callCol = col;
            b->argIndex = (unsigned)i;
            b->formalUsr = usr_of(formal);
            b->hasFormal = 1;
            b->formalIndex = (unsigned)i;
            b->mapping = strdup("default");
            snprintf(b->argExpr, sizeof(b->argExpr), "<default>");
        }
    }
}

/* ---------------- CHA ---------------- */
static int in_set(StrVec *set, const char *usr) {
    for (size_t i = 0; i < set->len; i++)
        if (strcmp(set->items[i], usr) == 0) return 1;
    return 0;
}

/* 收集 base 的所有传递派生类 usr（BFS + seen 防环） */
static void collect_derived(const char *base, StrVec *out) {
    StrVec seen = {0}, q = {0};
    sv_push(&seen, base);
    sv_push(&q, base);
    size_t head = 0;
    while (head < q.len) {
        const char *b = q.items[head++];
        for (size_t i = 0; i < ninherits; i++) {
            if (strcmp(inherits[i].baseUsr, b) == 0) {
                if (!in_set(&seen, inherits[i].derivedUsr)) {
                    sv_push(&seen, inherits[i].derivedUsr);
                    sv_push(&q, inherits[i].derivedUsr);
                    sv_push(out, inherits[i].derivedUsr);
                }
            }
        }
    }
    sv_free(&seen);
    sv_free(&q);
}

/* CHA：某虚方法的全部具体 override 目标（含自身类与所有派生类） */
static void cha_targets(Sym *method, StrVec *out) {
    if (!method->parentUsr) {
        sv_push(out, method->usr);
        return;
    }
    StrVec class_set = {0};
    sv_push(&class_set, method->parentUsr);
    collect_derived(method->parentUsr, &class_set);

    char sig[4096];
    snprintf(sig, sizeof(sig), "%s|%s", method->name,
             method->typeText ? method->typeText : "");
    for (size_t i = 0; i < nsyms; i++) {
        Sym *s = &syms[i];
        if (!sym_is_function(s) || !s->parentUsr) continue;
        if (!in_set(&class_set, s->parentUsr)) continue;
        char ss[4096];
        snprintf(ss, sizeof(ss), "%s|%s", s->name, s->typeText ? s->typeText : "");
        if (s->isVirtual && !s->isPureVirtual && strcmp(ss, sig) == 0)
            sv_push(out, s->usr);
    }
    if (out->len == 0) sv_push(out, method->usr);
    sv_free(&class_set);
}

/* ---------------- 访问器 ---------------- */
typedef struct { int pass; } VisitorData;

static enum CXChildVisitResult visitor(CXCursor c, CXCursor parent, CXClientData cd) {
    VisitorData *vd = (VisitorData *)cd;
    enum CXCursorKind k = clang_getCursorKind(c);

    if (vd->pass == 1) {
        /* 继承边：CXXBaseSpecifier（其 location 在类声明处，通常项目内） */
        if (k == CXCursor_CXXBaseSpecifier) {
            char *bfile = NULL;
            unsigned bline, bcol;
            if (loc_of(c, &bfile, &bline, &bcol) && is_project_file(bfile)) {
                CXCursor base = clang_getCursorReferenced(c);
                CXCursor cls = parent; /* 直接父光标 = 派生类声明（semantic parent 为空） */
                if (!clang_Cursor_isNull(base) && !clang_Cursor_isNull(cls)) {
                    char *derived = usr_of(cls);
                    char *baseusr = usr_of(base);
                    Inherit *ih = new_inherit();
                    ih->derivedUsr = derived;
                    ih->baseUsr = baseusr;
                    enum CX_CXXAccessSpecifier acc = clang_getCXXAccessSpecifier(c);
                    ih->access = strdup(acc == CX_CXXPublic ? "public"
                                        : acc == CX_CXXProtected ? "protected" : "private");
                    ih->isVirtual = clang_isVirtualBase(c);
                }
            }
            free(bfile);
            return CXChildVisit_Recurse;
        }

        if (!is_decl_kind(k)) return CXChildVisit_Recurse;

        char *file = NULL;
        unsigned line, col;
        if (!loc_of(c, &file, &line, &col)) return CXChildVisit_Recurse;
        if (!is_project_file(file)) {
            free(file);
            return CXChildVisit_Recurse;
        }

        /* VarDecl：文件作用域→Variable；函数作用域→LocalVariable（C-02 作用域归属）；其它跳过 */
        const char *kindOverride = NULL;
        char *scopeParent = NULL;
        if (k == CXCursor_VarDecl) {
            CXCursor p = clang_getCursorSemanticParent(c);
            enum CXCursorKind pk = clang_getCursorKind(p);
            if (is_function_kind(pk)) {
                kindOverride = "LocalVariable";
                scopeParent = usr_of(p);
            } else if (pk == CXCursor_TranslationUnit || pk == CXCursor_Namespace) {
                if (pk == CXCursor_Namespace) scopeParent = usr_of(p);
            } else {
                free(file);
                return CXChildVisit_Recurse;
            }
        }

        char *nm = xstr(clang_getCursorSpelling(c));
        if (is_noise_name(nm)) {
            free(nm);
            free(file);
            return CXChildVisit_Recurse;
        }

        Sym *s = new_sym();
        s->usr = usr_of(c);
        s->name = nm;
        s->qualifiedName = qualified_name(c);
        s->kind = strdup(kindOverride ? kindOverride : kind_str(k));
        s->file = file; /* 接管所有权 */
        s->line = line;
        s->col = col;
        loc_end(c, &s->endLine, &s->endCol);
        s->linkage = strdup(linkage_str(clang_getCursorLinkage(c)));

        if (is_function_kind(k)) {
            CXString m = clang_Cursor_getMangling(c);
            const char *mc = clang_getCString(m);
            if (mc && mc[0]) s->mangledName = strdup(mc);
            clang_disposeString(m);
        }

        s->isDefinition = clang_isCursorDefinition(c) != 0;
        s->typeText = xstr(clang_getTypeSpelling(clang_getCursorType(c)));
        s->isConst = clang_isConstQualifiedType(clang_getCursorType(c)) != 0;

        enum CX_StorageClass sc = clang_Cursor_getStorageClass(c);
        if (sc == CX_SC_Static) s->storageClass = strdup("static");

        if (k == CXCursor_CXXMethod) {
            s->isVirtual = clang_CXXMethod_isVirtual(c) != 0;
            s->isPureVirtual = clang_CXXMethod_isPureVirtual(c) != 0;
            s->isStaticMethod = clang_CXXMethod_isStatic(c) != 0;
        }
        if (scopeParent) {
            s->parentUsr = scopeParent; /* 接管所有权 */
        } else if (is_function_kind(k) || k == CXCursor_FieldDecl || k == CXCursor_ParmDecl) {
            s->parentUsr = k == CXCursor_ParmDecl ? scope_parent_usr(c) : decl_parent_usr(c);
        }
        if (is_function_kind(k)) {
            size_t sn = strlen(s->name) + (s->typeText ? strlen(s->typeText) : 0) + 2;
            s->signature = malloc(sn);
            snprintf(s->signature, sn, "%s|%s", s->name, s->typeText ? s->typeText : "");
        }
        if (is_function_kind(k) && clang_isCursorDefinition(c)) {
            CXSourceRange r = clang_getCursorExtent(c);
            CXFile sf = NULL, ef = NULL;
            unsigned so = 0, eo = 0;
            clang_getExpansionLocation(clang_getRangeStart(r), &sf, NULL, NULL, &so);
            clang_getExpansionLocation(clang_getRangeEnd(r), &ef, NULL, NULL, &eo);
            if (sf && sf == ef) record_fn_extent(s->usr, file, so, eo);
        }
        return CXChildVisit_Recurse;
    }

    /* ---- pass 2：调用边 ---- */
    if (k == CXCursor_CallExpr || k == CXCursor_CXXNewExpr) {
        char *file = NULL;
        unsigned line, col, off;
        if (!loc_of_off(c, &file, &line, &col, &off)) return CXChildVisit_Recurse;
        if (!is_project_file(file)) {
            free(file);
            return CXChildVisit_Recurse;
        }

        /* caller：按源码范围包含判定（稳健于函数局部 extern 声明的语义父 bug） */
        char *caller = resolve_caller_by_extent(file, off);
        if (!caller) {
            free(file);
            return CXChildVisit_Recurse;
        }

        CXCursor callee = clang_getCursorReferenced(c);
        if (clang_Cursor_isNull(callee)) {
            /* C++ new 表达式：被调构造函数从类型声明里找 */
            if (k == CXCursor_CXXNewExpr) {
                CXType pt = clang_getPointeeType(clang_getCursorType(c));
                CXCursor typeDecl = clang_getTypeDeclaration(pt);
                char *ctorUsr = NULL;
                CXCursor ctorCur = clang_getNullCursor();
                if (!clang_Cursor_isNull(typeDecl) &&
                    pick_constructor(typeDecl, c, &ctorUsr, &ctorCur)) {
                    Edge *e = new_edge();
                    e->callerUsr = strdup(caller);
                    e->calleeUsr = ctorUsr;
                    e->kind = strdup("direct");
                    e->file = strdup(file);
                    e->line = line;
                    e->col = col;
                    record_bindings(caller, ctorUsr, ctorCur, c, file, line, col);
                    free(ctorUsr);
                    free(file);
                    return CXChildVisit_Recurse;
                }
            }
            /* 间接调用（函数指针）：记录未解析点，目标交给 SVF（C-01） */
            char *raw = NULL;
            const char *reason = classify_indirect(c, &raw);
            record_unresolved(caller, raw, reason, file, line, col);
            free(raw);
            free(file);
            return CXChildVisit_Recurse;
        }
        enum CXCursorKind ck = clang_getCursorKind(callee);
        if (!is_function_kind(ck)) {
            /* 被引用的是变量/参数/字段（经函数指针的调用）：按间接调用归类 */
            char *raw = NULL;
            const char *reason = classify_indirect(c, &raw);
            record_unresolved(caller, raw, reason, file, line, col);
            free(raw);
            free(file);
            return CXChildVisit_Recurse;
        }
        char *cname = xstr(clang_getCursorSpelling(callee));
        if (is_noise_name(cname)) {
            free(cname);
            free(file);
            return CXChildVisit_Recurse;
        }
        free(cname);

        char *calleeusr = usr_of(callee);
        Sym *msym = find_sym_by_usr(calleeusr);
        /* 被引用但未被遍历的函数（模板实例化等）：若在项目内则合成符号 */
        if (!msym) {
            if (build_function_sym(callee)) msym = find_sym_by_usr(calleeusr);
        }
        /* 项目外被调函数：合成 isExternal 轻量符号，避免悬空边 */
        if (!msym) {
            if (synthesize_external_sym(callee)) msym = find_sym_by_usr(calleeusr);
        }
        int is_virtual = (ck == CXCursor_CXXMethod) && msym && msym->isVirtual;

        if (is_virtual) {
            StrVec targets = {0};
            cha_targets(msym, &targets);
            for (size_t i = 0; i < targets.len; i++) {
                Edge *e = new_edge();
                e->callerUsr = strdup(caller);
                e->calleeUsr = strdup(targets.items[i]);
                e->kind = strdup("virtual-cha");
                e->file = strdup(file);
                e->line = line;
                e->col = col;
            }
            sv_free(&targets);
        } else {
            Edge *e = new_edge();
            e->callerUsr = strdup(caller);
            e->calleeUsr = strdup(calleeusr);
            e->kind = strdup("direct");
            e->file = strdup(file);
            e->line = line;
            e->col = col;
        }
        record_bindings(caller, calleeusr, callee, c, file, line, col);
        free(calleeusr);
        free(file);
        return CXChildVisit_Recurse;
    }

    return CXChildVisit_Recurse;
}

/* ---------------- JSON 输出 ---------------- */
static void json_escape(const char *s) {
    putchar('"');
    for (const unsigned char *p = (const unsigned char *)s; *p; p++) {
        unsigned char ch = *p;
        switch (ch) {
            case '"': fputs("\\\"", stdout); break;
            case '\\': fputs("\\\\", stdout); break;
            case '\b': fputs("\\b", stdout); break;
            case '\f': fputs("\\f", stdout); break;
            case '\n': fputs("\\n", stdout); break;
            case '\r': fputs("\\r", stdout); break;
            case '\t': fputs("\\t", stdout); break;
            default:
                if (ch < 0x20) printf("\\u%04x", ch);
                else putchar(ch);
        }
    }
    putchar('"');
}

static void emit_symbol(const Sym *s) {
    putchar('{');
    printf("\"usr\":"); json_escape(s->usr);
    printf(",\"name\":"); json_escape(s->name);
    printf(",\"qualifiedName\":"); json_escape(s->qualifiedName);
    printf(",\"kind\":"); json_escape(s->kind);
    printf(",\"file\":"); json_escape(s->file);
    printf(",\"line\":%u,\"col\":%u,\"endLine\":%u,\"endCol\":%u",
           s->line, s->col, s->endLine, s->endCol);
    printf(",\"linkage\":"); json_escape(s->linkage);
    if (s->mangledName) { printf(",\"mangledName\":"); json_escape(s->mangledName); }
    printf(",\"isDefinition\":%s", s->isDefinition ? "true" : "false");
    if (s->isImplicit) printf(",\"isImplicit\":true");
    if (s->isExternal) printf(",\"isExternal\":true");
    if (s->typeText) { printf(",\"typeText\":"); json_escape(s->typeText); }
    if (s->isConst) printf(",\"isConst\":true");
    if (s->storageClass) { printf(",\"storageClass\":"); json_escape(s->storageClass); }
    if (s->signature) { printf(",\"signature\":"); json_escape(s->signature); }
    if (s->isVirtual) printf(",\"isVirtual\":true");
    if (s->isPureVirtual) printf(",\"isPureVirtual\":true");
    if (s->isStaticMethod) printf(",\"isStaticMethod\":true");
    if (s->parentUsr) { printf(",\"parentUsr\":"); json_escape(s->parentUsr); }
    putchar('}');
}

static void emit_edge(const Edge *e) {
    putchar('{');
    printf("\"callerUsr\":"); json_escape(e->callerUsr);
    printf(",\"calleeUsr\":"); json_escape(e->calleeUsr);
    printf(",\"kind\":"); json_escape(e->kind);
    const char *conf = strcmp(e->kind, "direct") == 0 ? "high"
                       : strcmp(e->kind, "virtual-cha") == 0 ? "medium"
                                                             : "low";
    printf(",\"confidence\":\"%s\"", conf);
    printf(",\"callSite\":{\"file\":"); json_escape(e->file);
    printf(",\"line\":%u,\"col\":%u}", e->line, e->col);
    putchar('}');
}

static void emit_unresolved(const Unresolved *u) {
    putchar('{');
    printf("\"siteFile\":"); json_escape(u->siteFile);
    printf(",\"siteLine\":%u,\"siteCol\":%u", u->siteLine, u->siteCol);
    if (u->callerUsr) {
        printf(",\"callerUsr\":");
        json_escape(u->callerUsr);
    }
    if (u->calleeRaw) {
        printf(",\"calleeRaw\":");
        json_escape(u->calleeRaw);
    }
    printf(",\"reason\":"); json_escape(u->reason);
    if (u->tuFile) {
        printf(",\"tuFile\":");
        json_escape(u->tuFile);
    }
    printf(",\"confidence\":\"none\"");
    putchar('}');
}

static void emit_binding(const Binding *b) {
    putchar('{');
    printf("\"callerUsr\":"); json_escape(b->callerUsr);
    printf(",\"calleeUsr\":"); json_escape(b->calleeUsr);
    printf(",\"callSite\":{\"file\":"); json_escape(b->callFile);
    printf(",\"line\":%u,\"col\":%u}", b->callLine, b->callCol);
    printf(",\"argIndex\":%u", b->argIndex);
    printf(",\"argExpr\":"); json_escape(b->argExpr);
    if (b->hasFormal) {
        printf(",\"formalUsr\":");
        json_escape(b->formalUsr);
    }
    printf(",\"formalIndex\":%u", b->formalIndex);
    printf(",\"mapping\":"); json_escape(b->mapping);
    putchar('}');
}

static void emit_inherit(const Inherit *ih) {
    putchar('{');
    printf("\"derivedUsr\":"); json_escape(ih->derivedUsr);
    printf(",\"baseUsr\":"); json_escape(ih->baseUsr);
    printf(",\"access\":"); json_escape(ih->access);
    if (ih->isVirtual) printf(",\"isVirtual\":true");
    putchar('}');
}

int main(int argc, char **argv) {
    const char *source = NULL;
    int flags_start = 0;

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--version") == 0) {
            printf("luoshu-extract 0.1.0 (libclang)\n");
            return 0;
        }
        if (strcmp(argv[i], "--project-root") == 0 && i + 1 < argc) {
            strncpy(project_root, argv[++i], PATH_MAX - 1);
            project_root_len = strlen(project_root);
            continue;
        }
        if (strcmp(argv[i], "--") == 0) {
            flags_start = i + 1;
            break;
        }
        if (!source && argv[i][0] != '-') {
            source = argv[i];
            continue;
        }
    }
    if (!source) {
        fprintf(stderr, "luoshu-extract: missing source file\n");
        return 2;
    }
    if (!project_root_len) {
        fprintf(stderr, "luoshu-extract: missing --project-root\n");
        return 2;
    }

    /* 初始化 cwd 并规范化 project_root（realpath 折叠 /mnt/d 挂载差异） */
    if (!getcwd(cwd, PATH_MAX)) cwd[0] = '\0';
    {
        char rp[PATH_MAX];
        if (realpath(project_root, rp)) {
            strncpy(project_root, rp, PATH_MAX - 1);
            project_root[PATH_MAX - 1] = '\0';
            project_root_len = strlen(project_root);
        }
    }

    /* 构建 clang 命令行参数（过滤问题 flag，只做语法解析） */
    int nflag = 0;
    const char **cc_args = malloc((argc - flags_start + 16) * sizeof(char *));
    cc_args[nflag++] = "-fsyntax-only";
    for (int i = flags_start; i < argc; i++) {
        const char *f = argv[i];
        if (strncmp(f, "-Wp,", 4) == 0) continue;
        if (strcmp(f, "-Werror") == 0 || strncmp(f, "-Werror=", 8) == 0) continue;
        if (strcmp(f, "-MMD") == 0 || strcmp(f, "-MD") == 0 || strcmp(f, "-MP") == 0 ||
            strcmp(f, "-MG") == 0) continue;
        cc_args[nflag++] = argv[i];
    }

    CXIndex idx = clang_createIndex(0, 0);
    CXTranslationUnit tu = NULL;
    enum CXErrorCode ec = clang_parseTranslationUnit2(
        idx, source, cc_args, nflag, NULL, 0, CXTranslationUnit_KeepGoing, &tu);
    if (ec != CXError_Success || !tu) {
        fprintf(stderr, "luoshu-extract: parse error code %d for %s\n", (int)ec, source);
        clang_disposeIndex(idx);
        free(cc_args);
        return 1;
    }

    CXCursor root = clang_getTranslationUnitCursor(tu);
    g_tu = tu;
    {
        char rp2[PATH_MAX];
        if (realpath(source, rp2)) {
            g_tu_file = strdup(rp2);
        } else {
            g_tu_file = strdup(source);
        }
    }
    VisitorData vd;
    vd.pass = 1;
    clang_visitChildren(root, visitor, &vd);
    vd.pass = 2;
    clang_visitChildren(root, visitor, &vd);

    printf("{\"symbols\":[");
    for (size_t i = 0; i < nsyms; i++) {
        if (i) putchar(',');
        emit_symbol(&syms[i]);
    }
    printf("],\"callEdges\":[");
    for (size_t i = 0; i < nedges; i++) {
        if (i) putchar(',');
        emit_edge(&edges[i]);
    }
    printf("],\"inheritEdges\":[");
    for (size_t i = 0; i < ninherits; i++) {
        if (i) putchar(',');
        emit_inherit(&inherits[i]);
    }
    printf("],\"unresolvedCalls\":[");
    for (size_t i = 0; i < nunresolveds; i++) {
        if (i) putchar(',');
        emit_unresolved(&unresolveds[i]);
    }
    printf("],\"paramBindings\":[");
    for (size_t i = 0; i < nbindings; i++) {
        if (i) putchar(',');
        emit_binding(&bindings[i]);
    }
    printf("]}\n");

    clang_disposeTranslationUnit(tu);
    clang_disposeIndex(idx);
    free(cc_args);
    return 0;
}
