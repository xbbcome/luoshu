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
#include <dirent.h>
#include <sys/stat.h>
#include <ctype.h>
#include <time.h>

/** 调试用阶段计时（LUOSHU_STAGE=1 时输出到 stderr） */
static double now_sec(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + (double)ts.tv_nsec / 1e9;
}

static void stage_log(const char *name, double since) {
    if (getenv("LUOSHU_STAGE")) fprintf(stderr, "[stage] %s %.1fs\n", name, now_sec() - since);
}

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

/* ---------------- R-04a：解析诊断（libclang KeepGoing 下错误不终止解析） ---------------- */
typedef struct {
    int severity;
    char *file;
    unsigned line, col;
    char *message;
} DiagRec;

static DiagRec diag_recs[3];
static int ndiag_recs = 0;
static int has_parse_error = 0;

static void collect_diagnostics(CXTranslationUnit tu) {
    unsigned total = clang_getNumDiagnostics(tu);
    for (unsigned i = 0; i < total; i++) {
        CXDiagnostic d = clang_getDiagnostic(tu, i);
        enum CXDiagnosticSeverity sev = clang_getDiagnosticSeverity(d);
        if (sev >= CXDiagnostic_Error) {
            has_parse_error = 1;
            if (ndiag_recs < 3) {
                DiagRec *r = &diag_recs[ndiag_recs++];
                memset(r, 0, sizeof(*r));
                r->severity = (int)sev;
                CXSourceLocation loc = clang_getDiagnosticLocation(d);
                CXFile f = NULL;
                unsigned off = 0;
                clang_getExpansionLocation(loc, &f, &r->line, &r->col, &off);
                if (f) {
                    CXString fn = clang_getFileName(f);
                    r->file = strdup(clang_getCString(fn) ? clang_getCString(fn) : "");
                    clang_disposeString(fn);
                } else {
                    r->file = strdup("");
                }
                CXString ms = clang_getDiagnosticSpelling(d);
                char *msg = strdup(clang_getCString(ms) ? clang_getCString(ms) : "");
                clang_disposeString(ms);
                if (strlen(msg) > 200) msg[200] = '\0';
                r->message = msg;
            }
        }
        clang_disposeDiagnostic(d);
    }
}

/* ---------------- 符号 ---------------- */
typedef struct {
    char *usr, *name, *qualifiedName, *kind, *file, *linkage, *mangledName,
         *typeText, *storageClass, *signature, *parentUsr;
    /* C-04/C-05 扩展字段（JSON 片段或纯文本，可空） */
    char *pointsToSet;    /* 变量初始化可确定的函数目标 JSON 数组 */
    char *underlyingType; /* typedef 底层类型 */
    char *typedefChain;   /* typedef 展开链 JSON 数组 */
    char *signatureInfo;  /* 函数签名规范化 JSON */
    char *templateArgs;   /* C-05：模板实参/形参名 JSON 数组 */
    unsigned line, col, endLine, endCol;
    int isDefinition, isImplicit, isConst, isVirtual, isPureVirtual, isStaticMethod;
    int isExternal; /* 项目外符号（系统/内核/第三方 API），仅为消除悬空边而合成 */
    int fromMacro;  /* 来自宏展开或本身是宏常量 */
} Sym;

static Sym *syms = NULL;
static size_t nsyms = 0, csyms = 0;

/* ---------------- C-06：操作表注册入口提示 ---------------- */
typedef struct {
    char *funcUsr;
    char *tableUsr;
    char *tableName;
    char *file;
    unsigned line;
} EntryHint;

static EntryHint *hints = NULL;
static size_t nhints = 0, chints = 0;

static EntryHint *new_hint(void) {
    if (nhints == chints) {
        chints = chints ? chints * 2 : 128;
        hints = realloc(hints, chints * sizeof(EntryHint));
    }
    EntryHint *h = &hints[nhints++];
    memset(h, 0, sizeof(EntryHint));
    return h;
}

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
    char *pointsToSet; /* C-04：间接/虚调用可确定的目标集合 JSON，可空 */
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
        case CXCursor_TypeAliasDecl: return "Typedef";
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
           k == CXCursor_TypeAliasDecl || k == CXCursor_Namespace;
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

static char *template_args_json(CXCursor c);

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
    s->templateArgs = template_args_json(c);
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
        char tmp[160];
        arg_text(child, tmp, sizeof(tmp));
        if (tmp[0] && strcmp(tmp, "<arg>") != 0) {
            *raw = strdup(tmp);
        } else {
            *raw = strdup(qualified_name(child));
        }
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

/* ---------------- C-04/C-05 辅助：初始化器目标、typedef 链、签名、宏 ---------------- */

static int in_set(StrVec *set, const char *usr); /* 见 CHA 段 */

/* JSON 字符串转义到动态缓冲区（USR 等不含引号，此处只需处理常见字符） */
static void jbuf_put(char **buf, size_t *len, size_t *cap, const char *s) {
    size_t need = strlen(s) * 2 + 8;
    if (*len + need > *cap) {
        *cap = (*len + need) * 2;
        *buf = realloc(*buf, *cap);
    }
    for (const char *p = s; *p; p++) {
        char ch = *p;
        switch (ch) {
            case '"': (*buf)[(*len)++] = '\\'; (*buf)[(*len)++] = '"'; break;
            case '\\': (*buf)[(*len)++] = '\\'; (*buf)[(*len)++] = '\\'; break;
            case '\n': (*buf)[(*len)++] = '\\'; (*buf)[(*len)++] = 'n'; break;
            case '\r': (*buf)[(*len)++] = '\\'; (*buf)[(*len)++] = 'r'; break;
            case '\t': (*buf)[(*len)++] = '\\'; (*buf)[(*len)++] = 't'; break;
            default: (*buf)[(*len)++] = ch;
        }
    }
    (*buf)[*len] = '\0';
}

/* 把 StrVec 序列化为 JSON 数组字符串（不转义，用于 USR 集合） */
static char *strvec_json(StrVec *v) {
    if (!v->len) return NULL;
    size_t total = 4;
    for (size_t i = 0; i < v->len; i++) total += strlen(v->items[i]) + 3;
    char *out = malloc(total);
    out[0] = '\0';
    strcat(out, "[");
    for (size_t i = 0; i < v->len; i++) {
        if (i) strcat(out, ",");
        strcat(out, "\"");
        strcat(out, v->items[i]);
        strcat(out, "\"");
    }
    strcat(out, "]");
    return out;
}

static enum CXChildVisitResult init_ref_cb(CXCursor c, CXCursor parent, CXClientData d) {
    (void)parent;
    StrVec *out = (StrVec *)d;
    enum CXCursorKind k = clang_getCursorKind(c);
    if (k == CXCursor_DeclRefExpr || k == CXCursor_MemberRefExpr ||
        k == CXCursor_UnaryOperator || k == CXCursor_UnexposedExpr) {
        CXCursor ref = clang_getCursorReferenced(c);
        if (!clang_Cursor_isNull(ref) && is_function_kind(clang_getCursorKind(ref))) {
            char *u = usr_of(ref);
            if (u[0] && !in_set(out, u)) sv_push(out, u);
            free(u);
            return CXChildVisit_Recurse;
        }
    }
    return CXChildVisit_Recurse;
}

/* 变量初始化器里能静态确定的函数目标（函数指针变量/数组/结构体字段初始化）。 */
static char *var_init_targets(CXCursor varDecl) {
    CXCursor init = clang_Cursor_getVarDeclInitializer(varDecl);
    if (clang_Cursor_isNull(init)) return NULL;
    StrVec out = {0};
    clang_visitChildren(init, init_ref_cb, &out);
    char *json = strvec_json(&out);
    sv_free(&out);
    return json;
}

/* ---------------- C-04 + R-07：函数指针初始化的候选目标 ----------------
 * 图谱里保留两类信号：
 *  1) 变量初始化器能确定的目标（VarDecl.pointsToSet）——调用点按变量名解析；
 *  2) 结构体字段初始化目标——调用点按成员名解析（如 ops->on_event）。
 * 调用点解析到候选时产 confidence=low 的 indirect-svf 边（callSite 为真实位置，
 * 与 SVF 的空位置边可区分）；解析不到才进入 unresolved_calls（不静默丢弃）。 */
typedef struct {
    char *field;  /* 字段名 */
    char *target; /* 目标函数 usr */
} FieldInit;

static FieldInit *field_inits = NULL;
static size_t nfield_inits = 0, cfield_inits = 0;

static void add_field_init(const char *field, const char *target) {
    if (!field || !target || !field[0] || !target[0]) return;
    for (size_t i = 0; i < nfield_inits; i++) {
        if (strcmp(field_inits[i].field, field) == 0 &&
            strcmp(field_inits[i].target, target) == 0)
            return;
    }
    if (nfield_inits == cfield_inits) {
        cfield_inits = cfield_inits ? cfield_inits * 2 : 128;
        field_inits = realloc(field_inits, cfield_inits * sizeof(FieldInit));
    }
    FieldInit *fi = &field_inits[nfield_inits++];
    fi->field = strdup(field);
    fi->target = strdup(target);
}

/* 极简 JSON 字符串数组解析（pointsToSet 只含未转义的 USR） */
static void json_to_strvec(const char *json, StrVec *out) {
    if (!json) return;
    const char *p = strchr(json, '[');
    if (!p) return;
    while (*p) {
        const char *q = strchr(p, '"');
        if (!q) break;
        const char *r = strchr(q + 1, '"');
        if (!r) break;
        size_t n = (size_t)(r - q - 1);
        if (n > 0) {
            char *item = malloc(n + 1);
            memcpy(item, q + 1, n);
            item[n] = '\0';
            if (!in_set(out, item)) sv_push(out, item);
            else free(item);
        }
        p = r + 1;
    }
}

static void resolve_init_targets(const char *raw, StrVec *out) {
    if (!raw || !raw[0]) return;
    for (size_t i = 0; i < nsyms; i++) {
        Sym *s = &syms[i];
        if (!s->pointsToSet || !s->name) continue;
        size_t n = strlen(s->name);
        if (strncmp(raw, s->name, n) != 0) continue;
        char c = raw[n];
        if (c != '\0' && c != '[' && c != '.' && c != '-' && c != ' ') continue;
        json_to_strvec(s->pointsToSet, out);
    }
    for (size_t i = 0; i < nfield_inits; i++) {
        if (strcmp(field_inits[i].field, raw) == 0 &&
            !in_set(out, field_inits[i].target))
            sv_push(out, field_inits[i].target);
    }
}

typedef struct {
    StrVec *fields;
} FieldNameCtx;

static enum CXChildVisitResult field_name_cb(CXCursor c, CXCursor parent, CXClientData d) {
    (void)parent;
    FieldNameCtx *ctx = (FieldNameCtx *)d;
    if (clang_getCursorKind(c) == CXCursor_FieldDecl) {
        char *nm = xstr(clang_getCursorSpelling(c));
        sv_push(ctx->fields, nm[0] ? nm : "<anon>");
        free(nm);
    }
    return CXChildVisit_Continue;
}

typedef struct {
    CXCursor init;
    StrVec *fields;
    StrVec targets; /* 当前元素收集到的目标函数 */
    int index;      /* 当前元素对应的字段序号 */
    int started;
} FiScan;

static void fi_flush(FiScan *s) {
    if (!s->started) return;
    if (s->targets.len > 0) {
        const char *field = (size_t)s->index < s->fields->len
                                ? s->fields->items[s->index]
                                : "<anon>";
        for (size_t i = 0; i < s->targets.len; i++)
            add_field_init(field, s->targets.items[i]);
    }
    sv_free(&s->targets);
    s->index++;
    s->started = 0;
}

static int same_extent(CXCursor a, CXCursor b) {
    CXSourceRange ra = clang_getCursorExtent(a), rb = clang_getCursorExtent(b);
    CXFile fa = NULL, fb = NULL;
    unsigned oa = 0, na = 0, ob = 0, nb = 0;
    clang_getExpansionLocation(clang_getRangeStart(ra), &fa, NULL, NULL, &oa);
    clang_getExpansionLocation(clang_getRangeEnd(ra), NULL, NULL, NULL, &na);
    clang_getExpansionLocation(clang_getRangeStart(rb), &fb, NULL, NULL, &ob);
    clang_getExpansionLocation(clang_getRangeEnd(rb), NULL, NULL, NULL, &nb);
    return fa && fb && fa == fb && oa == ob && na == nb;
}

static enum CXChildVisitResult fi_scan_cb(CXCursor c, CXCursor parent, CXClientData d) {
    FiScan *s = (FiScan *)d;
    if (clang_getCursorKind(parent) == CXCursor_InitListExpr && same_extent(parent, s->init)) {
        /* 直接子节点 = 一个字段元素（clang 已按字段声明顺序展开） */
        fi_flush(s);
        s->started = 1;
        s->targets = (StrVec){0};
        return CXChildVisit_Recurse;
    }
    if (clang_getCursorKind(c) == CXCursor_DeclRefExpr) {
        CXCursor ref = clang_getCursorReferenced(c);
        if (!clang_Cursor_isNull(ref) && is_function_kind(clang_getCursorKind(ref))) {
            char *u = usr_of(ref);
            if (u[0] && !in_set(&s->targets, u)) sv_push(&s->targets, u);
            free(u);
        }
    }
    return CXChildVisit_Recurse;
}

/* 结构体/联合体变量的初始化器 → 字段名 → 目标函数。clang 的 InitListExpr 已按字段
 * 声明顺序展开（designated initializer 也被规整成字段顺序），因此按序号映射字段名。 */
static void collect_field_inits(CXCursor varDecl) {
    CXCursor init = clang_Cursor_getVarDeclInitializer(varDecl);
    if (clang_Cursor_isNull(init)) return;
    CXCursor td = clang_getTypeDeclaration(clang_getCursorType(varDecl));
    enum CXCursorKind tk = clang_getCursorKind(td);
    if (tk != CXCursor_StructDecl && tk != CXCursor_UnionDecl && tk != CXCursor_ClassDecl)
        return;
    StrVec fields = {0};
    FieldNameCtx fctx = { &fields };
    clang_visitChildren(td, field_name_cb, &fctx);
    if (fields.len == 0) {
        sv_free(&fields);
        return;
    }
    FiScan scan = { init, &fields, {0}, 0, 0 };
    clang_visitChildren(init, fi_scan_cb, &scan);
    fi_flush(&scan);
    sv_free(&fields);
}

/* 间接调用点解析到初始化候选时生产边；返回 1 表示已产出（跳过 unresolved）。 */
static int emit_init_candidate_edges(const char *caller, const char *raw,
                                     char *file, unsigned line, unsigned col) {
    StrVec cand = {0};
    resolve_init_targets(raw, &cand);
    if (cand.len == 0) {
        sv_free(&cand);
        return 0;
    }
    char *pts = strvec_json(&cand);
    for (size_t i = 0; i < cand.len; i++) {
        Edge *e = new_edge();
        e->callerUsr = strdup(caller);
        e->calleeUsr = strdup(cand.items[i]);
        e->kind = strdup("indirect-svf");
        e->file = strdup(file);
        e->line = line;
        e->col = col;
        e->pointsToSet = pts ? strdup(pts) : NULL;
    }
    free(pts);
    sv_free(&cand);
    return 1;
}
static void collect_entry_hints(CXCursor varDecl, const char *tableUsr,
                                const char *tableName, const char *file,
                                unsigned line) {
    CXCursor init = clang_Cursor_getVarDeclInitializer(varDecl);
    if (clang_Cursor_isNull(init)) return;
    StrVec out = {0};
    clang_visitChildren(init, init_ref_cb, &out);
    for (size_t i = 0; i < out.len; i++) {
        int dup = 0;
        for (size_t j = 0; j < nhints; j++) {
            if (strcmp(hints[j].funcUsr, out.items[i]) == 0 &&
                hints[j].tableUsr && strcmp(hints[j].tableUsr, tableUsr) == 0) {
                dup = 1;
                break;
            }
        }
        if (dup) continue;
        EntryHint *h = new_hint();
        h->funcUsr = strdup(out.items[i]);
        h->tableUsr = strdup(tableUsr ? tableUsr : "");
        h->tableName = strdup(tableName ? tableName : "");
        h->file = strdup(file ? file : "");
        h->line = line;
    }
    sv_free(&out);
}

/* C-05：模板实参。实例化函数用 clang_Cursor_getNumTemplateArguments 取 typed/integral 实参；
 * 模板模式（语义父为 FunctionTemplate/ClassTemplate）取模板形参名（如 T）。 */
static enum CXChildVisitResult tparam_cb(CXCursor c, CXCursor parent, CXClientData d) {
    (void)parent;
    StrVec *v = (StrVec *)d;
    enum CXCursorKind k = clang_getCursorKind(c);
    if (k == CXCursor_TemplateTypeParameter || k == CXCursor_NonTypeTemplateParameter ||
        k == CXCursor_TemplateTemplateParameter) {
        CXString s = clang_getCursorSpelling(c);
        const char *cs = clang_getCString(s);
        if (cs && cs[0]) sv_push(v, cs);
        clang_disposeString(s);
    }
    return CXChildVisit_Continue;
}

static char *template_args_json(CXCursor c) {
    StrVec parts = {0};
    int n = clang_Cursor_getNumTemplateArguments(c);
    for (int i = 0; i < n; i++) {
        enum CXTemplateArgumentKind kind = clang_Cursor_getTemplateArgumentKind(c, i);
        char buf[1024];
        if (kind == CXTemplateArgumentKind_Type) {
            CXType t = clang_Cursor_getTemplateArgumentType(c, i);
            CXString ts = clang_getTypeSpelling(t);
            const char *sp = clang_getCString(ts);
            if (!sp) sp = "";
            snprintf(buf, sizeof buf, "%s", sp);
            sv_push(&parts, buf);
            clang_disposeString(ts);
        } else if (kind == CXTemplateArgumentKind_Integral) {
            long long v = clang_Cursor_getTemplateArgumentValue(c, i);
            snprintf(buf, sizeof buf, "%lld", v);
            sv_push(&parts, buf);
        }
    }
    if (parts.len == 0) {
        CXCursor p = clang_getCursorSemanticParent(c);
        enum CXCursorKind pk = clang_getCursorKind(p);
        if (pk == CXCursor_FunctionTemplate || pk == CXCursor_ClassTemplate ||
            pk == CXCursor_ClassTemplatePartialSpecialization) {
            clang_visitChildren(p, tparam_cb, &parts);
        }
    }
    char *json = strvec_json(&parts);
    sv_free(&parts);
    return json;
}

/* typedef / type alias 展开链：返回链 JSON 与底层类型拼写。 */
static char *typedef_chain_json(CXCursor c, char **underlying) {
    StrVec out = {0};
    char *name = xstr(clang_getCursorSpelling(c));
    sv_push(&out, name);
    free(name);
    CXType t = clang_getTypedefDeclUnderlyingType(c);
    for (int depth = 0; depth < 10; depth++) {
        if (t.kind == CXType_Invalid) break;
        char *sp = xstr(clang_getTypeSpelling(t));
        sv_push(&out, sp);
        CXCursor tdecl = clang_getTypeDeclaration(t);
        enum CXCursorKind tk = clang_getCursorKind(tdecl);
        if (tk == CXCursor_TypedefDecl || tk == CXCursor_TypeAliasDecl) {
            CXType nt = clang_getTypedefDeclUnderlyingType(tdecl);
            if (nt.kind != CXType_Invalid && nt.kind != t.kind) {
                free(sp);
                t = nt;
                continue;
            }
            if (underlying) *underlying = sp;
            break;
        }
        if (underlying) *underlying = sp;
        break;
    }
    char *json = strvec_json(&out);
    for (size_t i = 0; i < out.len; i++) free(out.items[i]);
    free(out.items);
    return json;
}

/* 原始（不转义）追加，用于拼接 JSON 语法 */
static void sb_append_raw(char **buf, size_t *len, size_t *cap, const char *s) {
    size_t n = strlen(s);
    if (*len + n + 1 > *cap) {
        *cap = (*len + n + 1) * 2;
        *buf = realloc(*buf, *cap);
    }
    memcpy(*buf + *len, s, n);
    *len += n;
    (*buf)[*len] = '\0';
}

/* 函数签名规范化 JSON：参数类型/名称列表 + 是否变参。 */
static char *signature_info_json(CXCursor c) {
    char *buf = malloc(256);
    size_t len = 0, cap = 256;
    buf[0] = '\0';
    sb_append_raw(&buf, &len, &cap, "{\"params\":[");
    int n = clang_Cursor_getNumArguments(c);
    for (int i = 0; i < n; i++) {
        CXCursor p = clang_Cursor_getArgument(c, i);
        if (clang_Cursor_isNull(p)) continue;
        char *pt = xstr(clang_getTypeSpelling(clang_getCursorType(p)));
        char *pn = xstr(clang_getCursorSpelling(p));
        if (i) sb_append_raw(&buf, &len, &cap, ",");
        sb_append_raw(&buf, &len, &cap, "{\"type\":\"");
        jbuf_put(&buf, &len, &cap, pt);
        sb_append_raw(&buf, &len, &cap, "\"");
        if (pn[0]) {
            sb_append_raw(&buf, &len, &cap, ",\"name\":\"");
            jbuf_put(&buf, &len, &cap, pn);
            sb_append_raw(&buf, &len, &cap, "\"");
        }
        sb_append_raw(&buf, &len, &cap, "}");
        free(pt);
        free(pn);
    }
    sb_append_raw(&buf, &len, &cap, "],\"variadic\":");
    sb_append_raw(&buf, &len, &cap, clang_Cursor_isVariadic(c) ? "true" : "false");
    sb_append_raw(&buf, &len, &cap, "}");
    return buf;
}

/* 宏常量：函数式宏/空宏跳过；kind=Macro，usr=macro:<name>@<file>。 */
static int build_macro_sym(CXCursor c) {
    if (clang_Cursor_isMacroFunctionLike(c)) return 0;
    char *file = NULL;
    unsigned line, col;
    if (!loc_of(c, &file, &line, &col)) return 0;
    if (!is_project_file(file)) {
        free(file);
        return 0;
    }
    CXSourceRange r = clang_getCursorExtent(c);
    CXToken *tokens = NULL;
    unsigned nt = 0;
    clang_tokenize(g_tu, r, &tokens, &nt);
    char *name = xstr(clang_getCursorSpelling(c));
    char *body = NULL;
    if (nt > 1) {
        size_t total = 2;
        for (unsigned i = 1; i < nt; i++) {
            CXString ts = clang_getTokenSpelling(g_tu, tokens[i]);
            const char *tc = clang_getCString(ts);
            if (tc) total += strlen(tc) + 1;
            clang_disposeString(ts);
        }
        body = malloc(total);
        body[0] = '\0';
        for (unsigned i = 1; i < nt; i++) {
            CXString ts = clang_getTokenSpelling(g_tu, tokens[i]);
            const char *tc = clang_getCString(ts);
            if (tc && tc[0]) {
                if (strlen(body)) strcat(body, " ");
                strcat(body, tc);
            }
            clang_disposeString(ts);
        }
    }
    clang_disposeTokens(g_tu, tokens, nt);
    if (!body || !body[0]) {
        free(body);
        free(name);
        free(file);
        return 0;
    }
    Sym *s = new_sym();
    char usr[PATH_MAX + 256];
    snprintf(usr, sizeof(usr), "macro:%s@%s", name, file);
    s->usr = strdup(usr);
    s->name = name;
    s->qualifiedName = strdup(name);
    s->kind = strdup("Macro");
    s->file = file;
    s->line = line;
    s->col = col;
    s->endLine = line;
    s->endCol = col;
    s->linkage = strdup("none");
    s->isDefinition = 1;
    s->isConst = clang_Cursor_isMacroBuiltin(c) ? 0 : 1;
    s->typeText = body;
    s->fromMacro = 1;
    return 1;
}

/* 位置是否来自宏展开：比较声明名的 spelling 与 expansion 位置
 * （libclang 对宏展开的声明，spelling 指向宏体内的名字 token）。 */
static int cursor_from_macro(CXCursor c) {
    CXSourceLocation loc = clang_getCursorLocation(c);
    CXFile ef = NULL, sf = NULL;
    unsigned el = 0, sl = 0, eo = 0, so = 0;
    clang_getExpansionLocation(loc, &ef, &el, NULL, &eo);
    clang_getSpellingLocation(loc, &sf, &sl, NULL, &so);
    if (!ef || !sf) return 0;
    if (ef != sf || el != sl || eo != so) return 1;
    return 0;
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
        if (s->isVirtual && !s->isPureVirtual && strcmp(ss, sig) == 0 &&
            !in_set(out, s->usr))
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

    /* 性能：系统头/内核头的子树对符号与调用边没有贡献，不下降。
     * 内核 TU 的系统头子树有十几万游标，是 rxrpc 单 TU 分钟级的来源。 */
    {
        char *pfile = NULL;
        unsigned pline, pcol;
        if (loc_of(c, &pfile, &pline, &pcol)) {
            int project = is_project_file(pfile);
            free(pfile);
            if (!project) return CXChildVisit_Continue;
        }
    }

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

        if (k == CXCursor_MacroDefinition) {
            build_macro_sym(c); /* C-05：宏常量节点 */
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
        /* C-04：文件作用域变量初始化器里能确定的函数目标 */
        if (k == CXCursor_VarDecl && !kindOverride) {
            s->pointsToSet = var_init_targets(c);
            collect_field_inits(c); /* R-07：字段级初始化候选，供 ops->field() 解析 */
        }
        /* C-05：typedef 展开链与底层类型 */
        if (k == CXCursor_TypedefDecl || k == CXCursor_TypeAliasDecl) {
            s->typedefChain = typedef_chain_json(c, &s->underlyingType);
        }
        /* C-05：函数签名规范化 */
        if (is_function_kind(k)) {
            s->signatureInfo = signature_info_json(c);
            s->templateArgs = template_args_json(c);
        }
        /* C-06：操作表注册 → 入口提示 */
        if (k == CXCursor_VarDecl && !kindOverride && s->pointsToSet) {
            collect_entry_hints(c, s->usr, s->name, s->file, s->line);
        }
        s->fromMacro = cursor_from_macro(c);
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
            /* 间接调用（函数指针）：先尝试初始化候选（R-07），解析不到才记未解析（C-01） */
            char *raw = NULL;
            const char *reason = classify_indirect(c, &raw);
            if (!emit_init_candidate_edges(caller, raw, file, line, col))
                record_unresolved(caller, raw, reason, file, line, col);
            free(raw);
            free(file);
            return CXChildVisit_Recurse;
        }
        enum CXCursorKind ck = clang_getCursorKind(callee);
        if (!is_function_kind(ck)) {
            /* 被引用的是变量/参数/字段（经函数指针的调用）：先按初始化候选解析（R-07） */
            char *raw = NULL;
            const char *reason = classify_indirect(c, &raw);
            if (!emit_init_candidate_edges(caller, raw, file, line, col))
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
            char *ptsJson = strvec_json(&targets);
            for (size_t i = 0; i < targets.len; i++) {
                Edge *e = new_edge();
                e->callerUsr = strdup(caller);
                e->calleeUsr = strdup(targets.items[i]);
                e->kind = strdup("virtual-cha");
                e->file = strdup(file);
                e->line = line;
                e->col = col;
                e->pointsToSet = ptsJson ? strdup(ptsJson) : NULL;
            }
            free(ptsJson);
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

/* ---------------- 过程内 def-use（C-03） ---------------- */
static void json_escape(const char *s);

typedef struct {
    char *funcUsr, *varUsr, *varName, *kind, *file, *stmtKind, *baseVar, *fieldText;
    unsigned line, col;
} DataFlow;

static DataFlow *dfs = NULL;
static size_t ndfs = 0, cdfs = 0;

static DataFlow *new_df(void) {
    if (ndfs == cdfs) {
        cdfs = cdfs ? cdfs * 2 : 256;
        dfs = realloc(dfs, cdfs * sizeof(DataFlow));
    }
    DataFlow *d = &dfs[ndfs++];
    memset(d, 0, sizeof(DataFlow));
    return d;
}

/* 简单字符串集合（去重 / 标记写入侧） */
typedef struct {
    char **keys;
    size_t cap, len;
} StrSet;

static unsigned long str_hash(const char *s) {
    unsigned long h = 5381;
    while (*s) h = h * 33 + (unsigned char)(*s++);
    return h;
}

static int sset_has(const StrSet *s, const char *k) {
    if (!s->cap || !k) return 0;
    size_t i = str_hash(k) % s->cap;
    while (s->keys[i]) {
        if (strcmp(s->keys[i], k) == 0) return 1;
        i = (i + 1) % s->cap;
    }
    return 0;
}

static void sset_grow(StrSet *s) {
    size_t ncap = s->cap ? s->cap * 2 : 1024;
    char **nk = calloc(ncap, sizeof(char *));
    for (size_t i = 0; i < s->cap; i++) {
        if (!s->keys[i]) continue;
        size_t j = str_hash(s->keys[i]) % ncap;
        while (nk[j]) j = (j + 1) % ncap;
        nk[j] = s->keys[i];
    }
    free(s->keys);
    s->keys = nk;
    s->cap = ncap;
}

static void sset_add(StrSet *s, const char *k) {
    if (!k) return;
    if (s->cap == 0 || s->len * 10 >= s->cap * 7) sset_grow(s);
    size_t i = str_hash(k) % s->cap;
    while (s->keys[i]) {
        if (strcmp(s->keys[i], k) == 0) return;
        i = (i + 1) % s->cap;
    }
    s->keys[i] = strdup(k);
    s->len++;
}

static StrSet df_seen;
static StrSet df_write_targets;

/* 游标子节点收集 */
typedef struct {
    CXCursor items[256];
    int n;
} CursorArr;

static enum CXChildVisitResult collect_child_cb(CXCursor c, CXCursor parent, CXClientData cd) {
    (void)parent;
    CursorArr *a = (CursorArr *)cd;
    if (a->n < 256) a->items[a->n++] = c;
    return CXChildVisit_Continue;
}

static void cursor_children(CXCursor c, CursorArr *out) {
    out->n = 0;
    clang_visitChildren(c, collect_child_cb, out);
}

/* 游标 extent 的首/尾 token 拼成的文本（去空白，截断 120 字符） */
static char *cursor_text(CXCursor c) {
    CXSourceRange r = clang_getCursorExtent(c);
    CXFile f = NULL;
    unsigned so = 0, eo = 0;
    clang_getExpansionLocation(clang_getRangeStart(r), &f, NULL, NULL, &so);
    clang_getExpansionLocation(clang_getRangeEnd(r), NULL, NULL, NULL, &eo);
    if (!f) return NULL;
    size_t n = 0;
    const char *content = clang_getFileContents(g_tu, f, &n);
    if (!content || so >= n) return NULL;
    if (eo > n) eo = n;
    if (eo <= so) eo = so + 1;

    char buf[512];
    size_t m = eo - so < sizeof(buf) - 1 ? eo - so : sizeof(buf) - 1;
    size_t w = 0;
    for (size_t i = 0; i < m; i++) {
        unsigned char ch = (unsigned char)content[so + i];
        if (ch == '\n' || ch == '\r' || ch == '\t') ch = ' ';
        if (ch == ' ' && w > 0 && buf[w - 1] == ' ') continue;
        buf[w++] = (char)ch;
    }
    while (w > 0 && buf[w - 1] == ' ') w--;
    buf[w] = '\0';
    if (w > 120) {
        buf[117] = '.';
        buf[118] = '.';
        buf[119] = '.';
        buf[120] = '\0';
        w = 120;
    }
    return strdup(buf);
}

static int cursor_has_token(CXCursor c, const char *want) {
    CXSourceRange r = clang_getCursorExtent(c);
    CXToken *toks = NULL;
    unsigned n = 0;
    clang_tokenize(g_tu, r, &toks, &n);
    int found = 0;
    for (unsigned i = 0; i < n; i++) {
        CXString s = clang_getTokenSpelling(g_tu, toks[i]);
        const char *sp = clang_getCString(s);
        if (sp && strcmp(sp, want) == 0) found = 1;
        clang_disposeString(s);
        if (found) break;
    }
    if (toks) clang_disposeTokens(g_tu, toks, n);
    return found;
}

static int cursor_first_token_is(CXCursor c, const char *want) {
    CXSourceRange r = clang_getCursorExtent(c);
    CXToken *toks = NULL;
    unsigned n = 0;
    clang_tokenize(g_tu, r, &toks, &n);
    int ret = 0;
    if (n > 0) {
        CXString s = clang_getTokenSpelling(g_tu, toks[0]);
        const char *sp = clang_getCString(s);
        ret = sp && strcmp(sp, want) == 0;
        clang_disposeString(s);
    }
    if (toks) clang_disposeTokens(g_tu, toks, n);
    return ret;
}

static int is_data_var_kind(enum CXCursorKind k) {
    return k == CXCursor_VarDecl || k == CXCursor_ParmDecl ||
           k == CXCursor_FieldDecl || k == CXCursor_EnumConstantDecl ||
           k == CXCursor_NonTypeTemplateParameter;
}

/* 判定赋值语句：返回 0 非赋值，1 普通赋值，2 复合赋值 */
static int cursor_assignment_kind(CXCursor c) {
    static const char *compound_ops[] = {"+=", "-=", "*=", "/=", "%=",
                                         "<<=", ">>=", "&=", "|=", "^="};
    CXSourceRange r = clang_getCursorExtent(c);
    CXToken *toks = NULL;
    unsigned n = 0;
    clang_tokenize(g_tu, r, &toks, &n);
    int ret = 0;
    for (unsigned i = 0; i < n && ret == 0; i++) {
        CXString s = clang_getTokenSpelling(g_tu, toks[i]);
        const char *sp = clang_getCString(s);
        if (sp) {
            if (strcmp(sp, "=") == 0) {
                ret = 1;
            } else {
                for (size_t j = 0; j < sizeof(compound_ops) / sizeof(compound_ops[0]); j++) {
                    if (strcmp(sp, compound_ops[j]) == 0) {
                        ret = 2;
                        break;
                    }
                }
            }
        }
        clang_disposeString(s);
    }
    if (toks) clang_disposeTokens(g_tu, toks, n);
    return ret;
}

static void df_key(char *out, size_t cap, const char *file, unsigned off) {
    snprintf(out, cap, "%s|%u", file && file[0] ? file : "", off);
}

static void df_emit(const char *funcUsr, const char *kind, CXCursor varCursor,
                    const char *varName, const char *file, unsigned line, unsigned col,
                    const char *stmtKind, const char *baseVar, const char *fieldText) {
    char key[PATH_MAX + 256];
    int hasVar = clang_Cursor_isNull(varCursor) == 0;
    snprintf(key, sizeof(key), "%s|%s|%s|%s|%u|%u",
             funcUsr ? funcUsr : "", kind, varName ? varName : "",
             fieldText ? fieldText : "", line, col);
    if (sset_has(&df_seen, key)) return;
    sset_add(&df_seen, key);

    DataFlow *d = new_df();
    d->funcUsr = strdup(funcUsr ? funcUsr : "");
    d->kind = strdup(kind);
    if (hasVar) {
        d->varUsr = usr_of(clang_getCursorReferenced(varCursor));
        if (!d->varUsr || !d->varUsr[0]) {
            free(d->varUsr);
            d->varUsr = NULL;
        }
    }
    d->varName = varName ? strdup(varName) : NULL;
    d->file = strdup(file ? file : "");
    d->line = line;
    d->col = col;
    d->stmtKind = stmtKind ? strdup(stmtKind) : NULL;
    d->baseVar = baseVar ? strdup(baseVar) : NULL;
    d->fieldText = fieldText ? strdup(fieldText) : NULL;
}

static void df_exclude_subtree(CXCursor c, const char *file, unsigned off) {
    char key[PATH_MAX + 32];
    df_key(key, sizeof(key), file, off);
    sset_add(&df_write_targets, key);
    CursorArr kids;
    cursor_children(c, &kids);
    for (int i = 0; i < kids.n; i++) {
        char *kf = NULL;
        unsigned kl = 0, kc = 0, ko = 0;
        if (loc_of_off(kids.items[i], &kf, &kl, &kc, &ko) && kf) {
            df_exclude_subtree(kids.items[i], kf, ko);
            free(kf);
        }
    }
}

static int df_is_excluded(const char *file, unsigned off) {
    char key[PATH_MAX + 32];
    df_key(key, sizeof(key), file, off);
    return sset_has(&df_write_targets, key);
}

/* 取表达式（可穿透隐式转换）的 DeclRefExpr 被引用声明 */
static CXCursor df_declref_target(CXCursor c) {
    int guard = 0;
    while (guard++ < 16) {
        enum CXCursorKind k = clang_getCursorKind(c);
        if (k == CXCursor_DeclRefExpr) return c;
        CursorArr kids;
        cursor_children(c, &kids);
        if (kids.n == 0) break;
        c = kids.items[0];
    }
    return clang_getNullCursor();
}

static void df_assignment(CXCursor c, const char *funcUsr, const char *file,
                          unsigned line, unsigned col, int compound) {
    CursorArr kids;
    cursor_children(c, &kids);
    if (kids.n < 2) return;
    CXCursor lhs = kids.items[0];
    enum CXCursorKind lk = clang_getCursorKind(lhs);
    char *lfile = NULL;
    unsigned ll = line, lc = col, lo = 0;
    if (loc_of_off(lhs, &lfile, &ll, &lc, &lo)) {
        if (lk == CXCursor_DeclRefExpr) {
            CXCursor target = lhs;
            char *nm = xstr(clang_getCursorSpelling(target));
            df_emit(funcUsr, "def", target, nm, file, line, col,
                    compound ? "compound-assign" : "assign", NULL, NULL);
            free(nm);
            df_exclude_subtree(lhs, lfile, lo);
        } else if (lk == CXCursor_MemberRefExpr) {
            CursorArr lk2;
            cursor_children(lhs, &lk2);
            char *baseText = lk2.n ? cursor_text(lk2.items[0]) : NULL;
            char *baseName = NULL;
            if (lk2.n) {
                CXCursor ref = df_declref_target(lk2.items[0]);
                if (!clang_Cursor_isNull(ref)) {
                    char *bn = xstr(clang_getCursorSpelling(ref));
                    if (bn[0]) baseName = strdup(bn);
                    free(bn);
                }
            }
            char *fieldText = cursor_text(lhs);
            df_emit(funcUsr, "write-field", clang_getNullCursor(), baseName, file, line, col,
                    compound ? "compound-assign" : "assign", baseText, fieldText);
            free(baseText);
            free(baseName);
            free(fieldText);
            df_exclude_subtree(lhs, lfile, lo);
        } else if (lk == CXCursor_ArraySubscriptExpr) {
            CursorArr lk2;
            cursor_children(lhs, &lk2);
            char *baseText = lk2.n ? cursor_text(lk2.items[0]) : NULL;
            char *fieldText = cursor_text(lhs);
            df_emit(funcUsr, "array-index", clang_getNullCursor(), NULL, file, line, col,
                    compound ? "compound-assign" : "assign", baseText, fieldText);
            free(baseText);
            free(fieldText);
            df_exclude_subtree(lhs, lfile, lo);
        }
        free(lfile);
    }
}

static enum CXChildVisitResult df_visitor(CXCursor c, CXCursor parent, CXClientData cd) {
    (void)parent;
    (void)cd;
    enum CXCursorKind k = clang_getCursorKind(c);
    char *file = NULL;
    unsigned line, col, off;
    if (!loc_of_off(c, &file, &line, &col, &off)) return CXChildVisit_Recurse;
    if (!is_project_file(file)) {
        /* 性能：def-use 只看项目内代码。头文件子树（内核头动辄十几万游标）
         * 往下遍历的每个节点都要做 locate/文本切片，是 rxrpc 这类大 TU 的
         * 主要开销；直接不下降子树。 */
        free(file);
        return CXChildVisit_Continue;
    }
    char *caller = resolve_caller_by_extent(file, off);
    if (!caller) {
        free(file);
        return CXChildVisit_Recurse;
    }

    int excluded = df_is_excluded(file, off);

    switch (k) {
        case CXCursor_BinaryOperator:
        case CXCursor_CompoundAssignOperator: {
            int a = cursor_assignment_kind(c);
            if (a > 0) {
                df_assignment(c, caller, file, line, col, a == 2);
            }
            break;
        }
        case CXCursor_VarDecl: {
            CursorArr kids;
            cursor_children(c, &kids);
            int has_init = 0;
            for (int i = 0; i < kids.n; i++) {
                enum CXCursorKind ck = clang_getCursorKind(kids.items[i]);
                if (ck == CXCursor_UnexposedExpr ||
                    ck == CXCursor_IntegerLiteral || ck == CXCursor_FloatingLiteral ||
                    ck == CXCursor_StringLiteral || ck == CXCursor_CharacterLiteral ||
                    ck == CXCursor_DeclRefExpr || ck == CXCursor_CallExpr ||
                    ck == CXCursor_UnaryOperator || ck == CXCursor_BinaryOperator ||
                    ck == CXCursor_CXXNewExpr || ck == CXCursor_InitListExpr ||
                    ck == CXCursor_MemberRefExpr ||
                    ck == CXCursor_ArraySubscriptExpr || ck == CXCursor_ParenExpr ||
                    ck == CXCursor_CStyleCastExpr) {
                    has_init = 1;
                    break;
                }
            }
            if (has_init) {
                char *nm = xstr(clang_getCursorSpelling(c));
                df_emit(caller, "def", c, nm, file, line, col, "decl-init", NULL, NULL);
                free(nm);
            }
            break;
        }
        case CXCursor_ParmDecl: {
            char *nm = xstr(clang_getCursorSpelling(c));
            if (nm[0]) df_emit(caller, "def", c, nm, file, line, col, "param", NULL, NULL);
            free(nm);
            break;
        }
        case CXCursor_ReturnStmt: {
            CursorArr kids;
            cursor_children(c, &kids);
            for (int i = 0; i < kids.n; i++) {
                CXCursor ref = df_declref_target(kids.items[i]);
                if (!clang_Cursor_isNull(ref)) {
                    char *nm = xstr(clang_getCursorSpelling(ref));
                    df_emit(caller, "return", ref, nm, file, line, col, "return", NULL, NULL);
                    free(nm);
                }
            }
            break;
        }
        case CXCursor_UnaryOperator: {
            if (cursor_first_token_is(c, "*")) {
                CursorArr kids;
                cursor_children(c, &kids);
                CXCursor ref = kids.n ? df_declref_target(kids.items[0]) : clang_getNullCursor();
                char *refName = NULL;
                if (!clang_Cursor_isNull(ref)) {
                    refName = xstr(clang_getCursorSpelling(ref));
                }
                char *text = cursor_text(c);
                df_emit(caller, "deref", ref, refName, file, line, col, "expr", refName, text);
                free(refName);
                free(text);
            }
            break;
        }
        case CXCursor_ArraySubscriptExpr: {
            if (excluded) break;
            CursorArr kids;
            cursor_children(c, &kids);
            char *baseText = kids.n ? cursor_text(kids.items[0]) : NULL;
            char *text = cursor_text(c);
            df_emit(caller, "array-index", clang_getNullCursor(), NULL, file, line, col,
                    "expr", baseText, text);
            free(baseText);
            free(text);
            break;
        }
        case CXCursor_MemberRefExpr: {
            if (excluded) break;
            CursorArr kids;
            cursor_children(c, &kids);
            char *baseText = kids.n ? cursor_text(kids.items[0]) : NULL;
            char *baseName = NULL;
            if (kids.n) {
                CXCursor ref = df_declref_target(kids.items[0]);
                if (!clang_Cursor_isNull(ref)) {
                    char *bn = xstr(clang_getCursorSpelling(ref));
                    if (bn[0]) baseName = strdup(bn);
                    free(bn);
                }
            }
            char *text = cursor_text(c);
            df_emit(caller, "read-field", clang_getNullCursor(), baseName, file, line, col,
                    "expr", baseText, text);
            free(baseText);
            free(baseName);
            free(text);
            break;
        }
        case CXCursor_CallExpr: {
            CursorArr kids;
            cursor_children(c, &kids);
            for (int i = 1; i < kids.n; i++) {
                CXCursor ref = df_declref_target(kids.items[i]);
                if (!clang_Cursor_isNull(ref)) {
                    char *nm = xstr(clang_getCursorSpelling(ref));
                    df_emit(caller, "call-arg", ref, nm, file, line, col, "call", NULL, NULL);
                    free(nm);
                    char *af = NULL;
                    unsigned al = 0, ac = 0, ao = 0;
                    if (loc_of_off(kids.items[i], &af, &al, &ac, &ao) && af) {
                        char key[PATH_MAX + 32];
                        df_key(key, sizeof(key), af, ao);
                        sset_add(&df_write_targets, key);
                        free(af);
                    }
                }
            }
            break;
        }
        case CXCursor_DeclRefExpr: {
            if (excluded) break;
            CXCursor ref = clang_getCursorReferenced(c);
            if (clang_Cursor_isNull(ref)) break;
            if (!is_data_var_kind(clang_getCursorKind(ref))) break;
            char *nm = xstr(clang_getCursorSpelling(ref));
            if (nm[0]) df_emit(caller, "use", c, nm, file, line, col, "expr", NULL, NULL);
            free(nm);
            break;
        }
        default:
            break;
    }

    /* caller 指向 fn_extents[].usr（全局数组所有），不归本函数释放：
     * 曾经 free(caller) 会把同一函数的 usr 多次释放，触发 double free。 */
    free(file);
    return CXChildVisit_Recurse;
}

static void emit_dataflow(const DataFlow *d) {
    putchar('{');
    printf("\"funcUsr\":"); json_escape(d->funcUsr);
    if (d->varUsr) { printf(",\"varUsr\":"); json_escape(d->varUsr); }
    if (d->varName) { printf(",\"varName\":"); json_escape(d->varName); }
    printf(",\"kind\":"); json_escape(d->kind);
    printf(",\"file\":"); json_escape(d->file);
    printf(",\"line\":%u,\"col\":%u", d->line, d->col);
    if (d->stmtKind) { printf(",\"stmtKind\":"); json_escape(d->stmtKind); }
    if (d->baseVar) { printf(",\"baseVar\":"); json_escape(d->baseVar); }
    if (d->fieldText) { printf(",\"fieldText\":"); json_escape(d->fieldText); }
    putchar('}');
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
    if (s->pointsToSet) { printf(",\"pointsToSet\":"); fputs(s->pointsToSet, stdout); }
    if (s->fromMacro) printf(",\"fromMacro\":true");
    if (s->underlyingType) { printf(",\"underlyingType\":"); json_escape(s->underlyingType); }
    if (s->typedefChain) { printf(",\"typedefChain\":"); fputs(s->typedefChain, stdout); }
    if (s->signatureInfo) { printf(",\"signatureInfo\":"); fputs(s->signatureInfo, stdout); }
    if (s->templateArgs) { printf(",\"templateArgs\":"); fputs(s->templateArgs, stdout); }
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
    if (e->pointsToSet) { printf(",\"pointsToSet\":"); fputs(e->pointsToSet, stdout); }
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

/* C-05：宏常量扫描。libclang 只有在 DetailedPreprocessingRecord 下才把
 * #define 暴露为 CXCursor_MacroDefinition，而该选项会让内核级 TU 慢 50 倍以上，
 * 因此改为直接扫描项目根目录下的 .c/.h 文本：#define NAME(…（函数式）不建节点，
 * 其余（对象式，含 include guard）都建 kind=Macro 节点。 */
static void scan_file_macros(const char *path) {
    FILE *fp = fopen(path, "r");
    if (!fp) return;
    char *line = NULL;
    size_t cap = 0;
    ssize_t n;
    unsigned lineno = 0;
    while ((n = getline(&line, &cap, fp)) >= 0) {
        (void)n;
        lineno++;
        char *p = line;
        while (*p == ' ' || *p == '\t') p++;
        if (strncmp(p, "#define", 7) != 0) continue;
        p += 7;
        while (*p == ' ' || *p == '\t') p++;
        if (!(isalpha((unsigned char)*p) || *p == '_')) continue;
        char *name = p;
        while (*p && (isalnum((unsigned char)*p) || *p == '_')) p++;
        size_t nlen = (size_t)(p - name);
        if (nlen == 0 || nlen >= 256) continue;
        if (*p == '(') continue; /* 函数式宏：不建节点 */
        char *val = p;
        while (*val == ' ' || *val == '\t') val++;
        char *vend = val + strlen(val);
        while (vend > val && (vend[-1] == '\n' || vend[-1] == '\r' || vend[-1] == ' ' || vend[-1] == '\t'))
            *--vend = '\0';
        char nm[256];
        memcpy(nm, name, nlen);
        nm[nlen] = '\0';
        char usr[PATH_MAX + 320];
        snprintf(usr, sizeof(usr), "macro:%s@%s", nm, path);
        if (find_sym_by_usr(usr)) continue;
        Sym *s = new_sym();
        s->usr = strdup(usr);
        s->name = strdup(nm);
        s->qualifiedName = strdup(nm);
        s->kind = strdup("Macro");
        s->file = strdup(path);
        s->line = lineno;
        s->col = (unsigned)(name - line) + 1;
        s->linkage = strdup("none");
        s->typeText = strdup(val);
        s->isDefinition = 1;
        s->fromMacro = 1;
    }
    free(line);
    fclose(fp);
}

static void scan_dir_macros(const char *dir) {
    DIR *d = opendir(dir);
    if (!d) return;
    struct dirent *ent;
    while ((ent = readdir(d)) != NULL) {
        if (!strcmp(ent->d_name, ".") || !strcmp(ent->d_name, "..")) continue;
        if (!strcmp(ent->d_name, ".git") || !strcmp(ent->d_name, ".luoshu") ||
            !strcmp(ent->d_name, "work"))
            continue;
        char path[PATH_MAX];
        snprintf(path, sizeof(path), "%s/%s", dir, ent->d_name);
        struct stat st;
        if (lstat(path, &st)) continue;
        if (S_ISDIR(st.st_mode)) {
            scan_dir_macros(path);
            continue;
        }
        if (!S_ISREG(st.st_mode)) continue;
        const char *dot = strrchr(ent->d_name, '.');
        if (!dot) continue;
        if (strcmp(dot, ".c") != 0 && strcmp(dot, ".h") != 0 &&
            strcmp(dot, ".cpp") != 0 && strcmp(dot, ".cc") != 0 &&
            strcmp(dot, ".cxx") != 0 && strcmp(dot, ".hpp") != 0)
            continue;
        scan_file_macros(path);
    }
    closedir(d);
}

static void scan_project_macros(void) {
    if (project_root_len) scan_dir_macros(project_root);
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
    double t0 = now_sec();
    CXTranslationUnit tu = NULL;
    enum CXErrorCode ec = clang_parseTranslationUnit2(
        idx, source, cc_args, nflag, NULL, 0,
        CXTranslationUnit_KeepGoing, &tu);
    if (ec != CXError_Success || !tu) {
        fprintf(stderr, "luoshu-extract: parse error code %d for %s\n", (int)ec, source);
        clang_disposeIndex(idx);
        free(cc_args);
        return 1;
    }

    CXCursor root = clang_getTranslationUnitCursor(tu);
    g_tu = tu;
    collect_diagnostics(tu);
    stage_log("parse", t0);
    scan_project_macros(); /* C-05：宏常量节点（不依赖 DetailedPreprocessingRecord） */
    stage_log("macros", t0);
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
    stage_log("pass1", t0);
    vd.pass = 2;
    clang_visitChildren(root, visitor, &vd);
    stage_log("pass2", t0);
    clang_visitChildren(root, df_visitor, NULL);
    stage_log("dataflow", t0);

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
    printf("],\"dataFlows\":[");
    for (size_t i = 0; i < ndfs; i++) {
        if (i) putchar(',');
        emit_dataflow(&dfs[i]);
    }
    printf("],\"entryHints\":[");
    for (size_t i = 0; i < nhints; i++) {
        if (i) putchar(',');
        putchar('{');
        printf("\"funcUsr\":"); json_escape(hints[i].funcUsr ? hints[i].funcUsr : "");
        printf(",\"tableUsr\":"); json_escape(hints[i].tableUsr ? hints[i].tableUsr : "");
        printf(",\"tableName\":"); json_escape(hints[i].tableName ? hints[i].tableName : "");
        printf(",\"file\":"); json_escape(hints[i].file ? hints[i].file : "");
        printf(",\"line\":%u}", hints[i].line);
    }
    printf("]");
    /* R-04a：解析状态与诊断摘要（错误不静默，正常 TU 不变） */
    printf(",\"status\":");
    json_escape(has_parse_error ? "parse-error" : "ok");
    printf(",\"diagnostics\":[");
    for (int di = 0; di < ndiag_recs; di++) {
        if (di) putchar(',');
        printf("{\"severity\":%d,\"file\":", diag_recs[di].severity);
        json_escape(diag_recs[di].file ? diag_recs[di].file : "");
        printf(",\"line\":%u,\"col\":%u,\"message\":", diag_recs[di].line, diag_recs[di].col);
        json_escape(diag_recs[di].message ? diag_recs[di].message : "");
        putchar('}');
    }
    printf("]}\n");

    clang_disposeTranslationUnit(tu);
    clang_disposeIndex(idx);
    free(cc_args);
    return 0;
}
