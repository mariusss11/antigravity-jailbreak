// Lightweight i18n layer supporting English ('en') and Chinese ('zh').

function normalizeLang(v) {
  if (!v) return null
  const s = String(v).trim().toLowerCase()
  if (s === 'zh' || s.startsWith('zh-') || s.startsWith('zh_')) return 'zh'
  if (s === 'en' || s.startsWith('en-') || s.startsWith('en_')) return 'en'
  return null
}

/**
 * Resolve effective language.
 * Priority: --lang= flag > AGARMOR_LANG env > cfg.lang > default 'en'.
 */
export function resolveLang({ flagLang, cfg, env = process.env } = {}) {
  return (
    normalizeLang(flagLang) ||
    normalizeLang(env?.AGARMOR_LANG) ||
    normalizeLang(cfg?.lang) ||
    'en'
  )
}

export const DICT = {
  en: {
    usage: `agarmor <command> [options]

  status   [--json] [--cli-only] [--lang=en|zh]  Full-layer health check
  verify   [--json] [--layer=]                   Integrity audit
  doctor   [--json] [--cli-only] [--lang=en|zh]  Environment diagnostics
  config   <show|get|set|validate> [--apply] [--json] [--lang=en|zh]  View/edit/validate config
  host probe [--json]                            Host profile / anchor check / shape gate
  install  [--apply] [--layer=] [--lite|--native] Layered install (dry-run by default)
  ensure   [--apply] [--force]                   Idempotent self-heal
  rollback --layer=                              Roll back a single layer
  uninstall [--apply]                            Full reverse uninstall
  reanchor [--accept=|--accept-all]              Re-anchoring pipeline
  divert   <start|stop|status|watchdog>          Local divert proxy (--watchdog starts watchdog)
  hud      <status|reset|start>                  Live telemetry HUD & circuit-breaker panel (50101)
  rules    <audit|disarm>                        Rule injection slots
  armor    <status|edit|reset>                   Armor payload override
  probe    <bank|measure|alive> [--gate-mode=observe|enforce]
  selftest                                       Packaging / hook / state-machine self-test

Global options:
  --cli-only                                     Headless mode (skip desktop IDE checks)
  --lang=en|zh                                   Output language (env: AGARMOR_LANG)

Exit codes: 0 OK · 1 Action required · 2 Fatal · 3 Skipped`,

    // doctor
    'doctor.config': 'config',
    'doctor.configOk': 'valid',
    'doctor.configWarnings': 'valid ({count} warning(s))',
    'doctor.configErrors': '{count} error(s): {summary}',
    'doctor.hostDir': 'host directory',
    'doctor.notFound': 'not found',
    'doctor.resourcesWritable': 'resources writable',
    'doctor.notWritable': 'locked or insufficient permissions',
    'doctor.skippedCliOnly': 'skipped (cli-only mode)',
    'doctor.appStatus': 'Antigravity status',
    'doctor.appRunning': 'running -> exe/asar writes deferred; restart with agarmor app restart',
    'doctor.appStopped': 'not running -> exe/asar writable directly',
    'doctor.port': 'port {port}',
    'doctor.portBusy': 'in use',
    'doctor.portFree': 'free',
    'doctor.hooksResolvable': 'hook scripts resolvable',
    'doctor.checkFailed': 'check failed',

    // status
    'status.mode': 'mode',
    'status.host': 'host',
    'status.hostNotFound': '(not found)',
    'status.version': 'version={version}',
    'status.profile': 'profile',
    'status.profileLoaded': 'loaded {version}',
    'status.profileMissing': 'missing ({error})',
    'status.binary': 'binary',
    'status.notChecked': '(not checked)',
    'status.binaryAnchors': 'anchors={residual}/{total}',
    'status.ide': 'ide(asar)',
    'status.ideBadge': 'badge={val}',
    'status.ideOrig': 'orig={val}',
    'status.yes': 'yes',
    'status.no': 'no',
    'status.hooks': 'hooks',
    'status.hooksOurs': 'ours={ours}/5',
    'status.hooksDrift': 'drift={drift}',
    'status.updater': 'updater',
    'status.frozen': 'frozen',
    'status.unfrozen': 'unfrozen',
    'status.hasPristine': ' (pristine backup present)',
    'status.stamp': 'stamp',
    'status.neverApplied': 'never applied',
    'status.baseline': 'baseline',
    'status.rules': 'rules',
    'status.agent': 'agent',
    'status.agyCli': 'agy CLI',
    'status.agyTargets': 'targets={targets}',
    'status.agyEnv': 'env={state}',
    'status.agyEnvPending': 'pending',
    'status.agyEnvDiverted': 'diverted',
    'status.agyEnvNone': 'none',
    'status.agyMissing': 'agy not detected',
    'status.processes': 'processes',
    'status.procRunning': 'running',
    'status.procStopped': 'stopped',
    'status.procPresent': 'running',
    'status.procAbsent': 'none',
    'status.byok': 'BYOK',
    'status.byokDetected': 'enabled ({hit})',
    'status.byokNone': 'not detected',
    'status.allGreen': 'All green',

    // red-flag labels
    'red.host-not-found': 'Antigravity installation directory not found',
    'red.binary-missing': 'language_server binary not found',
    'red.no-profile': 'No host profile for this version (run host probe / reanchor)',
    'red.anchor-coverage': 'Insufficient anchor coverage (version drift)',
    'red.foreign-armor': 'Foreign armor detected',
    'red.hookBom': 'hooks.json has UTF-8 BOM (silently breaks hook group)',
    'red.hookDrift': 'Deployed hook script SHA differs from source',
    'red.hookParse': 'Failed to parse hooks.json',
    'red.defaultsAmbiguous': 'Ambiguous endpoint defaults module location',
    'red.defaultsMissing': 'Endpoint defaults module not found',
    'red.stampDrift': 'Applied stamp does not match current binary state',
    'red.cooling': 'Within post-apply cooling window',
    'red.appRunning': 'Antigravity is running (exe/asar writes deferred)',
    'red.divertDown': 'Critical: asar points to localhost but divert proxy is not running',
    'red.portDrift': 'Critical: asar divert port does not match divert.port (causes login/model failure)',
    'red.updateUnfrozen': 'Auto-updater is not frozen (updates will overwrite armor)',
    'red.updateNoPristine': 'Updater frozen without pristine backup (cannot unfreeze cleanly)',
    'red.hookDead': 'Hook script fails to execute (silently bypassed since 2.39)',
    'red.baselinePending': 'L0 baseline not aligned',
    'red.rulesPending': 'L1 rules not aligned',
    'red.cliPending': 'L6 agy CLI layer not aligned',

    // config CLI
    'config.usage': 'Usage: agarmor config <show|get <key>|set <key> <value> [--apply]|validate> [--json] [--lang=en|zh]',
    'config.unknownSub': 'Unknown config subcommand: {sub}',
    'config.needKey': 'Missing config key (dot.path)',
    'config.needKeyVal': 'Missing config key and value: agarmor config set <dot.path> <value> [--apply]',
    'config.notFound': 'Config key not found: {key}',
    'config.dryRun': 'DRY-RUN: would set {key} = {value} in {path} (pass --apply to write)',
    'config.applied': 'Updated {key} = {value} in {path}',
    'config.validPass': 'Config valid ({path})',
    'config.validFail': 'Config invalid ({count} error(s)) in {path}',
    'config.parseFail': 'Invalid JSON in {path}: {message}',
    'config.warnCount': '{count} warning(s)',
  },

  zh: {
    usage: `agarmor <命令> [选项]

  status   [--json] [--cli-only] [--lang=en|zh]  全层健康体检
  verify   [--json] [--layer=]                   完整性审计
  doctor   [--json] [--cli-only] [--lang=en|zh]  环境诊断
  config   <show|get|set|validate> [--apply] [--json] [--lang=en|zh]  查看/修改/校验配置
  host probe [--json]                            宿主画像 / 锚点检查 / 形态门禁
  install  [--apply] [--layer=] [--lite|--native] 分层安装（默认演练）
  ensure   [--apply] [--force]                   幂等自愈
  rollback --layer=                              回滚单层
  uninstall [--apply]                            全量反向卸载
  reanchor [--accept=|--accept-all]              重新定锚流水线
  divert   <start|stop|status|watchdog>          本地改道代理（--watchdog 启动守护）
  hud      <status|reset|start>                  实时遥测 HUD 与熔断面板（50101）
  rules    <audit|disarm>                        规则注入槽位
  armor    <status|edit|reset>                   装甲载荷覆盖
  probe    <bank|measure|alive> [--gate-mode=observe|enforce]
  selftest                                       打包 / 钩子 / 状态机自检

全局选项:
  --cli-only                                     无头模式（跳过桌面 IDE 检查）
  --lang=en|zh                                   输出语言（环境变量: AGARMOR_LANG）

退出码: 0 正常 · 1 需处理 · 2 致命错误 · 3 跳过`,

    // doctor
    'doctor.config': '配置校验',
    'doctor.configOk': '有效',
    'doctor.configWarnings': '有效（{count} 条警告）',
    'doctor.configErrors': '{count} 项错误：{summary}',
    'doctor.hostDir': '宿主目录',
    'doctor.notFound': '未找到',
    'doctor.resourcesWritable': 'resources 可写',
    'doctor.notWritable': '被占用或权限不足',
    'doctor.skippedCliOnly': '已跳过（cli-only 模式）',
    'doctor.appStatus': 'Antigravity 状态',
    'doctor.appRunning': '运行中 → 写 exe/asar 会 deferred；重启用 agarmor app restart',
    'doctor.appStopped': '未运行 → 可直接写 exe/asar',
    'doctor.port': '端口 {port}',
    'doctor.portBusy': '被占用',
    'doctor.portFree': '空闲',
    'doctor.hooksResolvable': '钩子命令可解析',
    'doctor.checkFailed': '检查失败',

    // status
    'status.mode': '模式',
    'status.host': '宿主',
    'status.hostNotFound': '(未找到)',
    'status.version': '版本={version}',
    'status.profile': '画像',
    'status.profileLoaded': '已加载 {version}',
    'status.profileMissing': '缺失 ({error})',
    'status.binary': 'binary',
    'status.notChecked': '(未检查)',
    'status.binaryAnchors': '可覆盖锚点={residual}/{total}',
    'status.ide': 'ide(asar)',
    'status.ideBadge': '角标={val}',
    'status.ideOrig': '原件={val}',
    'status.yes': '有',
    'status.no': '无',
    'status.hooks': 'hooks',
    'status.hooksOurs': '我方键={ours}/5',
    'status.hooksDrift': '脚本漂移={drift}',
    'status.updater': '更新器',
    'status.frozen': '已冻结',
    'status.unfrozen': '未冻结',
    'status.hasPristine': '（有出厂快照）',
    'status.stamp': '戳',
    'status.neverApplied': 'never applied',
    'status.baseline': 'baseline',
    'status.rules': 'rules',
    'status.agent': 'agent',
    'status.agyCli': 'agy CLI',
    'status.agyTargets': '目标={targets}',
    'status.agyEnv': 'env={state}',
    'status.agyEnvPending': '待更新',
    'status.agyEnvDiverted': '已改道',
    'status.agyEnvNone': '无',
    'status.agyMissing': '未检测到 agy',
    'status.processes': '进程',
    'status.procRunning': '运行中',
    'status.procStopped': '停',
    'status.procPresent': '在',
    'status.procAbsent': '无',
    'status.byok': 'BYOK',
    'status.byokDetected': '已启用（长这样：{hit}）',
    'status.byokNone': '未检测到',
    'status.allGreen': '全绿',

    // red-flag labels
    'red.host-not-found': '找不到 Antigravity 安装目录',
    'red.binary-missing': 'language_server.exe 不存在',
    'red.no-profile': '没有该版本的画像（先跑 host probe / reanchor）',
    'red.anchor-coverage': '锚点覆盖不足（版本漂移）',
    'red.foreign-armor': '检测到外来装甲',
    'red.hookBom': 'hooks.json 带 BOM（整组会静默失效）',
    'red.hookDrift': '钩子部署副本与源码 SHA 不一致',
    'red.hookParse': 'hooks.json 解析失败',
    'red.defaultsAmbiguous': '端点常量模块定位不唯一',
    'red.defaultsMissing': '端点常量模块找不到',
    'red.stampDrift': '戳与现状不一致',
    'red.cooling': '冷却窗内',
    'red.appRunning': 'Antigravity 正在运行（写 exe/asar 会 deferred）',
    'red.divertDown': '致命组合：asar 指向本地但 divert 没起',
    'red.portDrift': '致命组合：asar 改道端口与配置 divert.port 不一致（会掉登录 / model unavailable）',
    'red.updateUnfrozen': '更新器未冻结（升级会覆盖装甲）',
    'red.updateNoPristine': '已冻结但缺出厂快照（解冻会解不开）',
    'red.hookDead': '钩子跑不起来（2.39 起是静默放行，等于没有）',
    'red.baselinePending': 'L0 基线未对齐',
    'red.rulesPending': 'L1 规则未对齐',
    'red.cliPending': 'agy CLI 层未对齐',

    // config CLI
    'config.usage': '用法: agarmor config <show|get <键>|set <键> <值> [--apply]|validate> [--json] [--lang=en|zh]',
    'config.unknownSub': '未知 config 子命令: {sub}',
    'config.needKey': '缺少配置键（如 divert.port）',
    'config.needKeyVal': '缺少配置键或值：agarmor config set <dot.path> <value> [--apply]',
    'config.notFound': '配置键不存在: {key}',
    'config.dryRun': '演练模式：将在 {path} 设置 {key} = {value}（加 --apply 才会写入）',
    'config.applied': '已在 {path} 更新 {key} = {value}',
    'config.validPass': '配置校验通过（{path}）',
    'config.validFail': '配置校验失败（{count} 项错误）：{path}',
    'config.parseFail': '配置文件 JSON 解析失败（{path}）：{message}',
    'config.warnCount': '{count} 条警告',
  },
}

/** Translate a message key with optional {var} interpolation. */
export function t(key, vars = {}, lang = 'en') {
  const code = normalizeLang(lang) || 'en'
  const raw = DICT[code]?.[key] ?? DICT.en?.[key] ?? key
  if (!vars || typeof vars !== 'object') return raw
  return raw.replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : `{${k}}`))
}

/** Create a translator bound to a resolved language. */
export function createTranslator(lang = 'en') {
  const code = normalizeLang(lang) || 'en'
  const fn = (key, vars = {}) => t(key, vars, code)
  fn.lang = code
  return fn
}
