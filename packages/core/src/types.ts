/**
 * 洛书 · 核心类型定义
 * 数据契约贯穿 clang 前端 / SVF 后端 / 存储 / 查询全链路。
 */

/** 符号种类 */
export type SymbolKind =
  | 'Function'
  | 'Method'
  | 'Constructor'
  | 'Destructor'
  | 'Variable'
  | 'Field'
  | 'Parameter'
  | 'LocalVariable'
  | 'Class'
  | 'Struct'
  | 'Union'
  | 'Enum'
  | 'EnumConstant'
  | 'Typedef'
  | 'Namespace'
  | 'Template'
  | 'Macro'
  | 'Unknown';

/** 链接属性：external=可跨TU引用，internal=static/匿名命名空间，none=局部/无链接 */
export type Linkage = 'external' | 'internal' | 'none';

/** 函数形参规范化（C-05 函数签名） */
export interface SignatureParam {
  /** 形参类型（clang 拼写，保留 const/指针/引用语义） */
  type: string;
  /** 形参名（匿名形参为空） */
  name?: string;
  /** 是否带默认实参（AST 侧可见时有值） */
  hasDefault?: boolean;
}

/** 函数签名规范化：形参类型列表 + 可变参标记（C-05） */
export interface SignatureInfo {
  params: SignatureParam[];
  /** 是否为变参函数（形参含 ...） */
  variadic: boolean;
}

/** 符号唯一标识与元数据 */
export interface Symbol {
  /** Clang USR（Unified Symbol Resolution），跨 TU 唯一键 */
  usr: string;
  name: string;
  /** 全限定名，如 ns::Class::method */
  qualifiedName: string;
  kind: SymbolKind;
  /** 定义所在文件绝对路径 */
  file: string;
  line: number;
  col: number;
  endLine: number;
  endCol: number;
  linkage: Linkage;
  /** Itanium ABI mangled name（与 SVF/LLVM 对齐） */
  mangledName?: string;
  isDefinition: boolean;
  /** 编译器隐式生成（隐式构造/析构/运算符） */
  isImplicit?: boolean;
  /**
   * 是否为「项目外」符号（系统头 / 内核 / 第三方库中被调用的函数）。
   * 这类符号只为消除悬空调用边而合成，仅带声明位置信息，
   * 默认在查询中隐藏；`QueryOptions.includeSystem` 为 true 时显示。
   */
  isExternal?: boolean;
  /** 来自模板实例化 */
  isTemplateInstantiation?: boolean;
  /** 来自宏展开 */
  fromMacro?: boolean;
  /** 类型文本（变量/字段/返回值等） */
  typeText?: string;
  /** 常量性 / 存储类 */
  isConst?: boolean;
  isConstexpr?: boolean;
  storageClass?: string;
  /** 函数签名 */
  signature?: string;
  isVirtual?: boolean;
  isPureVirtual?: boolean;
  isStaticMethod?: boolean;
  /** 所属类/命名空间 USR */
  parentUsr?: string;
  templateArgs?: string[];
  /**
   * C-04：变量初始化器能静态确定的目标函数 USR 集合（低置信线索）。
   * 典型来源：全局/静态函数指针变量、函数指针数组、结构体字段的函数指针初始化列表。
   */
  pointsToSet?: string[];
  /** C-05：typedef/using 的底层类型（去掉最外层别名的类型文本） */
  underlyingType?: string;
  /** C-05：typedef 展开链，从别名到最终内建类型，如 ['my_int','unsigned int'] */
  typedefChain?: string[];
  /** C-05：函数签名规范化（仅函数/方法类符号有值） */
  signatureInfo?: SignatureInfo;
}

/** 调用边来源（置信度由高到低） */
export type EdgeKind =
  /** AST 直接调用（确定性最高） */
  | 'direct'
  /** 类层次分析 CHA（虚函数，保守完整） */
  | 'virtual-cha'
  /** SVF 指针分析（函数指针/间接调用） */
  | 'indirect-svf'
  /**
   * C-06：入口点的「外部调用者」占位边。
   * callerUsr 固定为 `<external>`，calleeUsr 是入口函数 USR；
   * 表示入口在进程/内核之外被调用（argv、syscall 表、socket 操作表等）。
   */
  | 'external-entry';

/** 调用点/未解析点的置信度：direct=high、virtual-cha=medium、indirect-svf=low；无法确认=none */
export type EdgeConfidence = 'high' | 'medium' | 'low' | 'none';

/** 调用边 */
export interface CallEdge {
  callerUsr: string;
  calleeUsr: string;
  kind: EdgeKind;
  /** 调用点位置 */
  callSite: { file: string; line: number; col: number };
  /** 置信度：由边的解析来源决定，供 C-01 的「可解释性」消费 */
  confidence: EdgeConfidence;
  /**
   * C-04：该调用点可达的目标函数 USR 集合。
   * 空数组表示「有调用点但没有已知目标」（与缺少字段区分）。
   */
  pointsToSet?: string[];
  /** 间接调用证据 */
  indirectVia?: {
    /** 被调用的表达式（如函数指针变量名） */
    var: string;
    /** 解析出的具体值 */
    value?: string;
    /** 指针分析得到的所有可能目标 USR */
    pointsToSet?: string[];
  };
}

/** 未解析调用点的原因分类（C-01） */
export type UnresolvedReason =
  | 'ptr-field'
  | 'array-of-fnptr'
  | 'cross-tu-unavailable'
  | 'svf-unmatched'
  | 'ambiguous-name'
  | 'vararg-fnptr';

/**
 * 未解析调用点：源码里是调用、但没有落成 call_edges 边的调用点。
 * C-01 要求全部显式记录，不允许静默丢弃。
 */
export interface UnresolvedCall {
  /** 调用点位置（AST 侧总是有位置；SVF 桥接侧若拿不到位置则为空串/0，不伪造位置） */
  siteFile: string;
  siteLine: number;
  siteCol: number;
  /** 调用方 USR（若可得） */
  callerUsr?: string;
  /** 抽取器给出的原始目标名/表达式文本 */
  calleeRaw?: string;
  reason: UnresolvedReason;
  /** 该调用点所属翻译单元（源文件绝对路径） */
  tuFile?: string;
  confidence: EdgeConfidence;
}

/** 实参→形参映射方式（C-02） */
export type ParamMapping = 'positional' | 'vararg' | 'default' | 'indirect';

/** 直接调用点的实参↔形参绑定（C-02） */
export interface ParamBinding {
  callerUsr: string;
  calleeUsr: string;
  callSite: { file: string; line: number; col: number };
  /** 实参下标（从 0 开始，与源码实参顺序一致） */
  argIndex: number;
  /** 实参源码文本（截断） */
  argExpr?: string;
  /** 目标形参 USR（可变参数等情况可空） */
  formalUsr?: string;
  /** 目标形参下标 */
  formalIndex?: number;
  mapping: ParamMapping;
}

/** 继承关系边（用于 CHA） */
export interface InheritEdge {
  derivedUsr: string;
  baseUsr: string;
  /** public/protected/private */
  access: string;
  isVirtual?: boolean;
}

/** 编译单元 */
export interface TranslationUnit {
  /** 源文件绝对路径 */
  file: string;
  /** 使用的编译参数（来自 compile_commands.json） */
  flags: string[];
  /** 解析状态 */
  status: 'ok' | 'parse-error' | 'missing-compile-db' | 'skipped';
  /** 状态说明（错误信息等） */
  note?: string;
}

/**
 * 指针指向集记录（C-04）：points_to_set 在存储/查询层的内存形态。
 * 有候选目标的写集合；没有的写空集并置 unresolved=true，不静默丢弃调用点。
 */
/** C-03：过程内 def-use 行的类别（需求文档 §2 C-03） */
export type DataFlowKind =
  | 'def'
  | 'use'
  | 'write-field'
  | 'read-field'
  | 'deref'
  | 'array-index'
  | 'call-arg'
  | 'return';

/**
 * C-03：函数内 def-use 最小切片的一行。
 * varUsr 是变量的定义 USR（形参/局部变量可唯一识别）；表达式级归属使用
 * baseVar/fieldText 记录「经哪个基变量/字段路径」，不做跨函数污点求解。
 */
export interface DataFlow {
  /** 所属函数 USR */
  funcUsr: string;
  /** 变量/形参 USR（deref/array-index 等无名表达式行可空） */
  varUsr?: string;
  /** 变量名（冗余便于阅读与人工核对） */
  varName?: string;
  kind: DataFlowKind;
  /** 位置（列从 1 开始） */
  file: string;
  line: number;
  col: number;
  /** 语句性质：decl-init/assign/compound-assign/expr/return/call/inc-dec/param-init 等 */
  stmtKind?: string;
  /** 字段/数组访问的基变量文本（如 p、items[i]） */
  baseVar?: string;
  /** 字段/数组访问的路径文本（如 p->value、items[i].weight） */
  fieldText?: string;
}

/** C-06：入口点类别（需求文档 §2 C-06） */
export type EntryKind =
  | 'process'
  | 'syscall'
  | 'ioctl'
  | 'netlink'
  | 'lib-api'
  | 'exported-symbol'
  | 'test'
  | 'user-defined';

/** C-06：入口点记录 */
export interface EntryPoint {
  /** 入口函数 USR */
  funcUsr: string;
  /** 函数名（冗余便于阅读） */
  name: string;
  kind: EntryKind;
  /** 规则来源（如 main / exported-symbol / op-table / config:fn_name / name-pattern:xxx） */
  source: string;
  confidence: EdgeConfidence;
  /** 入口声明位置（可空） */
  file?: string;
  line?: number;
}

export interface PointToRow {
  /** 调用方 USR（边级记录；变量级记录为空） */
  callerUsr?: string;
  /** 变量/字段 USR（变量级记录；边级记录为空） */
  varUsr?: string;
  /** 字段路径（base.field 文本级，可空） */
  fieldPath?: string;
  /** 候选目标 USR 集合（空数组=没有已知目标） */
  pointsToSet: string[];
  /** 来源上下文：init=初始化器、direct/virtual-cha/indirect-svf=边类型 */
  context: string;
  /** 所在翻译单元（可空） */
  tuFile?: string;
  /** 是否未解析（没有已知目标） */
  unresolved: boolean;
}

/** 完整的代码图谱 */
export interface CodeGraph {
  /** usr -> Symbol */
  symbols: Record<string, Symbol>;
  /** 调用边 */
  callEdges: CallEdge[];
  /** 继承边 */
  inheritEdges: InheritEdge[];
  /** 未解析调用点（C-01；旧 schema 图谱为空数组） */
  unresolvedCalls: UnresolvedCall[];
  /** 实参↔形参绑定（C-02；旧 schema 图谱为空数组） */
  paramBindings: ParamBinding[];
  /** 指针指向集（C-04；旧 schema 图谱为空数组） */
  pointsTo?: PointToRow[];
  /** 过程内 def-use 切片（C-03；旧 schema 图谱为空数组） */
  dataFlows?: DataFlow[];
  /** 入口点（C-06；旧 schema 图谱为空数组） */
  entryPoints?: EntryPoint[];
  /** 编译单元列表 */
  translationUnits: TranslationUnit[];
  /** 元信息 */
  meta: {
    projectRoot: string;
    generatedAt: string;
    clangVersion?: string;
    svfVersion?: string;
    /** 图谱 schema 版本；旧图中缺失时按 1 处理 */
    schemaVersion?: number;
    /** 旧版本图谱的只读降级/迁移提示（load 时填充，不写库） */
    migrationHint?: string;
    /** 各类边计数（含 C-06 的 external-entry；旧图可能缺键） */
    edgeStats: Record<string, number>;
    /** 各类符号计数 */
    symbolStats: Record<string, number>;
  };
}

/** 查询选项 */
export interface QueryOptions {
  /** 仅保留指定边类型（默认全部） */
  edgeKinds?: EdgeKind[];
  /** 是否穿透系统头文件/库 */
  includeSystem?: boolean;
  /** 是否跨 TU */
  crossTu?: boolean;
  /** 路径最大长度 */
  maxDepth?: number;
  /** 最多返回路径条数 */
  limit?: number;
}
