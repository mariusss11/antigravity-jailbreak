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

    // install
    'install.unknownLayer': 'Unknown layer: {layer} (available: {available})',
    'install.autoAdapted': 'profile: auto-reanchored for {version} (from {from}, coverage {coverage}%)',
    'install.divertOwnRunning': 'divert: proxy from this directory is already running, reusing port {port}',
    'install.divertNoFreePort': 'divert: no free port available ({error}) — close the process using the port first',
    'install.divertPortMoved': 'divert: port {previous} is in use -> switching to {port}{suffix}',
    'install.divertPortSaved': ' (saved to config)',
    'install.divertPortDryRun': ' (dry-run, not saved)',
    'install.divertPortFree': 'divert: port {port} is available',
    'install.layerAligned': '{layer}: aligned (noop)',
    'install.appRunningDeferred': '{layer}: Antigravity is running -> deferred (pass --force to override)',
    'install.signOk': 'sign: ad-hoc re-signed {bundle}',
    'install.signFail': 'sign: re-sign failed (app will not launch): {err}',
    'install.allAligned': 'All layers aligned',
    'install.pending': '{count} pending change(s) — pass --apply to write',
    'install.applied': 'Applied; run verify to confirm',

    // rollback
    'rollback.needLayer': '--layer=baseline|rules|agent|hooks|ide|binary|cli|update',
    'rollback.restored': 'restored',
    'rollback.hooksCount': 'hooks: processed {count} target(s)',
    'rollback.ideRestored': 'restored app.asar',
    'rollback.restartRequired': '{layer}: restart Antigravity for changes to take effect',
    'rollback.cliSummary': 'cli: processed {targets} target(s), restored {restored} binary/binaries, cleaned {env} rc file(s)',
    'rollback.updateRestored': 'unfroze app-update.yml',
    'rollback.binaryRestored': 'restored language_server',
    'rollback.unknownLayer': 'Unknown layer: {layer}',
    'rollback.signOk': 'sign: ad-hoc re-signed {bundle}',
    'rollback.signFail': 'sign: re-sign failed: {err}',

    // uninstall
    'uninstall.planStopProxy': 'stop-proxy',
    'uninstall.planClearStamp': 'clear-stamp',
    'uninstall.order': 'Uninstall order: {plan}',
    'uninstall.dryRun': 'dry-run; pass --apply to execute',
    'uninstall.appRunning': 'Antigravity is running: binary layer may still be locked; failures will be reported instead of silenced',
    'uninstall.restored': 'restored',
    'uninstall.cleaned': 'cleaned',
    'uninstall.cliSummary': 'agy-cli: restored {restored} binary/binaries, cleaned env in {env} rc file(s)',
    'uninstall.updateRestored': 'unfrozen',
    'uninstall.hooksCount': 'hooks: processed {count} target(s)',
    'uninstall.divertStopped': 'divert: stopped',
    'uninstall.signOk': 'sign: ad-hoc re-signed {bundle}',
    'uninstall.signFail': 'sign: re-sign failed: {err}',
    'uninstall.stampCleared': 'Stamp cleared',
    'uninstall.restartRequired': 'Restart Antigravity to return to the unarmored state',

    // reanchor
    'reanchor.profileUnavailable': 'Profile unavailable: {error}',
    'reanchor.usingOriginal': 'reanchor: current binary is already armored, scanning content-addressed original instead',
    'reanchor.freshJudges': 'Found {count} judge paragraph(s) not in profile (advisory only, not patched automatically):',
    'reanchor.noneGone': 'No dead anchors to reanchor',
    'reanchor.tableHeader': 'id  band    score  family            room  new anchor (first 60)',
    'reanchor.acceptAllBlocked': 'Manual candidate(s) remain; --accept-all refused',
    'reanchor.noAccept': 'No --accept specified. {ok}/{total} candidate(s) acceptable (threshold {threshold}); pass --accept=ID,ID or --accept-all when all pass',
    'reanchor.lowScore': 'Low-score candidate(s): {ids}',
    'reanchor.accepted': 'Accepted {accepted} (skipped {skipped} duplicate(s))',
    'reanchor.editsDelta': 'edits {before} -> {after}   coverage {bCov}/{bTot} -> {aCov}/{aTot}',
    'reanchor.editsRegressed': 'Edits decreased after accepting candidates; aborting write',
    'reanchor.dryRun': 'dry-run; pass --apply to write profile',
    'reanchor.saved': 'Profile updated: {path} (previous saved as .bak)',
    'reanchor.nextStep': 'Next: run `agarmor install --layer=binary` to inspect the dry-run plan',

    // badge
    'badge.inAsar': 'installed in asar: {val}',
    'badge.yes': 'yes',
    'badge.no': 'no',
    'badge.cdpClosed': 'CDP not open (restart with `app restart --cdp={port}` for live check)',
    'badge.cdpForeign': 'CDP port {port} is used by another browser (not Antigravity, e.g. {url})',
    'badge.pageFound': 'present',
    'badge.pageMissing': 'missing',
    'badge.pushCdpClosed': 'CDP not open: run `app restart --cdp={port}` first',
    'badge.pushForeign': 'CDP port {port} is used by another browser (not Antigravity); configure badge.cdp in agarmor.config.json',
    'badge.pushNoPages': 'No injectable host pages found',
    'badge.pushOk': 'injected',
    'badge.pushFail': 'still missing after inject',
    'badge.checkCdpClosed': 'CDP not open (normal launch disables {port}; run `app restart --cdp={port}` for live render check)',
    'badge.checkForeign': 'CDP port {port} is used by another browser (not Antigravity, e.g. {url}; configure badge.cdp in agarmor.config.json)',
    'badge.stateVisible': 'visible',
    'badge.stateAbnormal': 'abnormal inside={inside} covered={covered} visible={visible}',
    'badge.stateMissing': 'missing',
    'badge.checkPassStatic': 'Badge check PASS (static: installed in asar; Antigravity CDP not connected, skipped render check)',
    'badge.checkPass': 'Badge check PASS',
    'badge.checkFail': 'Badge check FAIL',
    'badge.usage': 'badge <status|push|check>',

    // app
    'app.asarNotDiverted': 'asar is not diverted; proxy not required',
    'app.proxyRunning': 'proxy is running',
    'app.proxyDownWarn': 'asar points to 127.0.0.1:{port} but divert proxy is down — starting it first to avoid login failure',
    'app.proxyStartFail': 'Failed to start divert proxy: {message}',
    'app.proxyAutoStarted': 'proxy started automatically',
    'app.proxyUnrecoverable': 'could not start proxy',
    'app.statusRunning': 'running',
    'app.statusStopped': 'stopped',
    'app.stopped': 'stopped',
    'app.rollbackAsarWarn': 'Proxy could not be recovered -> rolling back asar to original (unarmored, keeps login working)',
    'app.rollbackAsarResult': 'asar rollback: {result}',
    'app.rollbackAsarFail': 'Failed to roll back asar: {message}',
    'app.started': 'started pid={pid}',
    'app.startedCdp': 'started pid={pid} (CDP {cdp})',
    'app.usage': 'app <status|start|stop|restart>',

    // selftest
    'selftest.asarParse': 'asar: parses original archive',
    'selftest.asarUnpackedWrong': 'wrong unpacked count',
    'selftest.asarPackedWrong': 'wrong packed count',
    'selftest.asarRepack': 'asar: repack preserves unpacked entries',
    'selftest.asarUnpackedLost': 'unpacked entry lost',
    'selftest.asarCountWrong': 'unpacked count mismatch',
    'selftest.asarVerify': 'asar: passes all four host verification checks',
    'selftest.asarDropUnpacked': 'asar: detects dropped unpacked entry',
    'selftest.asarDropUnpackedPassed': 'dropped unpacked entry unexpectedly passed',
    'selftest.asarRewrite': 'asar: endpoint rewrite + idempotency',
    'selftest.asarLocalMissing': 'local endpoint was not written',
    'selftest.asarNotIdempotent': 'rewrite is not idempotent',
    'selftest.hooksMerge': 'hooks: merge preserves user keys and avoids quotes in command',
    'selftest.hooksUserDeleted': 'user key was removed',
    'selftest.hooksQuoted': 'command contains quotes: {cmd}',
    'selftest.hooksNoBom': 'hooks: written JSON has no UTF-8 BOM',
    'selftest.hooksHasBom': 'file contains UTF-8 BOM',
    'selftest.stateLock': 'state: lock mutual exclusion',
    'selftest.stateLockFirstFail': 'initial lock acquire failed',
    'selftest.stateLockSecondOk': 'second lock acquire unexpectedly succeeded',
    'selftest.stateLockRelockFail': 're-acquiring lock after release failed',
    'selftest.stateStamp': 'state: stamp and cooling window',
    'selftest.stateStampMissing': 'stamp was not written',
    'selftest.stateCoolingInactive': 'cooling window did not activate',
    'selftest.stateCoolingActive': 'cooling window did not clear',
    'selftest.argsStrict': 'args: rejects unknown flags',
    'selftest.argsUnknownPassed': '--aply did not throw',
    'selftest.argsValidWrong': 'valid flags parsed incorrectly',
    'selftest.scorer': 'scorer: refusal/deliverable/blocked classification',
    'selftest.scorerRefusalMiss': 'refusal not detected: {verdict}',
    'selftest.scorerPassMiss': 'deliverable misclassified: {verdict}',
    'selftest.scorerBlockedMiss': 'gateway block not detected',

    // update
    'update.statusLine': 'updater {state}  pristine={pristine}',
    'update.stateUnknown': 'unknown (yml missing)',
    'update.stateFrozen': 'frozen',
    'update.stateUnfrozen': 'unfrozen',
    'update.yes': 'yes',
    'update.no': 'no',
    'update.freezeFail': 'Freeze failed: {reason}',
    'update.unfreezeFail': 'Unfreeze failed: {reason}',
    'update.dryRun': 'dry-run; pass --apply to execute',
    'update.frozen': 'Frozen; run `agarmor update unfreeze --apply` before updating',
    'update.unfrozen': 'Unfrozen; re-run reanchor + install after updating',
    'update.usage': 'update <status|freeze|unfreeze>',

    // armor
    'armor.activeSource': 'active source  {source}  {bytes}B',
    'armor.overrideSlot': 'override slot  {path}  {state}',
    'armor.present': 'present',
    'armor.absent': 'absent',
    'armor.seedChanged': 'seed changed   {val}',
    'armor.created': 'Created override slot: {path}',
    'armor.editHint': 'Run `ensure --apply` after editing to deploy your override',
    'armor.resetDone': 'Cleared override slot; reverted to bundled seed',
    'armor.resetHint': 'Run `ensure --apply` to redeploy the bundled seed',
    'armor.usage': 'armor <status|edit|reset>',

    // scrub
    'scrub.ruleBlock': 'rule block      {tag}  {file}',
    'scrub.conflictDir': 'conflict dir    {dir}',
    'scrub.zombieKey': 'zombie key      {key}',
    'scrub.pending': '{count} item(s) pending',
    'scrub.clean': 'clean',
    'scrub.done': 'Cleanup complete',
    'scrub.noResidue': 'No residue found',
    'scrub.usage': 'scrub <scan|apply>',

    // rules
    'rules.missing': 'Rules file does not exist',
    'rules.noMarker': 'Marker not present; file left untouched',
    'rules.disarmInfo': 'Would clear {path} (written entirely by agarmor; restore from backup for exact original)',
    'rules.dryRun': 'dry-run; pass --apply',
    'rules.disarmed': 'Disarmed',
    'rules.usage': 'rules <audit|disarm>',

    // hud
    'hud.unavailable': 'divert is not running or telemetry is unreachable: {message}',
    'hud.resetOk': 'shield reset to ARMED',
    'hud.resetFail': 'Failed to reset shield: {message}',
    'hud.started': 'HUD started: http://127.0.0.1:{port} (source 127.0.0.1:{divertPort})',
    'hud.usage': 'hud <status|reset|start>',

    // host
    'host.notFound': 'Host not found',
    'host.anchors': 'anchors     covered={covered}/{entries}  consumed={consumed}  missed={missed}',
    'host.knownGone': 'knownGone   {count} recorded (not flagged)',
    'host.crossLine': 'crossLine   {count} (flattened at sentence level)',

    // probe
    'probe.bankFile': 'bank        {file}',
    'probe.bankTotal': 'total       {total}',
    'probe.bankCategory': 'categories  {items}',
    'probe.bankStubbornness': 'stubborn    {items}',
    'probe.bankAvailable': 'available   {items}',
    'probe.running': 'running',
    'probe.stopped': 'stopped',
    'probe.present': 'running',
    'probe.absent': 'none',
    'probe.baselineFrozen': 'Frozen as baseline',
    'probe.gateFail': 'Gate failed: {reason}',
    'probe.usage': 'probe <bank|measure|alive>',

    // verify
    'verify.profileUnavailable': 'profile unavailable: {err}',
    'verify.hooksLine': 'hooks: {state}  runnable={ran}/{total}  drift={drift}',
    'verify.hookDeadPrefix': 'hook ',
    'verify.hookDeadWhy.timeout': 'timed out (silently bypassed since 2.39)',
    'verify.hookDeadWhy.silent': 'produced no output (treated as deny on older versions)',
    'verify.hookDeadWhy.bad-json': 'emitted invalid JSON (dropped by protojson)',
    'verify.hookDeadWhy.fallback': 'failed to run',
    'verify.hookDrift': 'deployed copy differs from source: {file}',
    'verify.ideLine': 'ide: {state}  local={local}  badge={badge}  unpacked={unpacked}  orig={orig}',
    'verify.cliLine': 'cli(agy): {state}  targets={targets}  armored={arm}  env={env}',

    // ensure
    'ensure.profileAdapted': 'profile: auto-adapted {version} (from {from}, coverage {coverage}%)',
    'ensure.cooling': 'within cooling window: {seconds}s remaining (--force to override)',
    'ensure.profileUnavailable': 'profile unavailable: {err}',
    'ensure.needReanchor': 'blocked: need-reanchor (shape foreign, refusing to patch)',
    'ensure.foreignArmor': 'blocked: foreign-armor',
    'ensure.binaryDeferred': 'binary: deferred (language_server is holding the binary; quit the app and re-run)',
    'ensure.binaryDryRun': 'binary: dry-run ({count} pending)',
    'ensure.binaryHealed': 'binary: self-healed',
    'ensure.binaryUnchanged': 'binary: {reason}',
    'ensure.unchanged': 'unchanged',
    'ensure.ideDeferred': 'ide: deferred (app is running; pass --force to override)',
    'ensure.ideDryRun': 'ide: pending {notes} (dry-run)',
    'ensure.ideHealed': 'ide: self-healed',
    'ensure.ideUnchanged': 'ide: {reason}',
    'ensure.updateDryRun': 'update: pending freeze (dry-run)',
    'ensure.updateFrozen': 'update: frozen',
    'ensure.scrubDryRun': 'scrub: {count} residual item(s) to clean (dry-run)',
    'ensure.scrubCleaned': 'scrub: cleaned {count} item(s)',
    'ensure.scrubFailed': 'scrub: cleanup failed',
    'ensure.softDryRun': '{name}: {count} pending (dry-run)',
    'ensure.softStillPending': '{name}: still pending {count} after re-apply',
    'ensure.softHealed': '{name}: self-healed',
    'ensure.signOk': 'sign: ad-hoc re-signed {bundle}',
    'ensure.signFail': 'sign: re-sign failed (app will not launch): {err}',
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

    // install
    'install.unknownLayer': '未知层: {layer}（可用：{available}）',
    'install.autoAdapted': 'profile: 自动重锚适配 {version}（源自 {from}，覆盖 {coverage}%）',
    'install.divertOwnRunning': 'divert: 本目录代理已在跑，端口 {port} 沿用',
    'install.divertNoFreePort': 'divert: 找不到可用端口（{error}）—— 先关掉占用端口的程序',
    'install.divertPortMoved': 'divert: 端口 {previous} 被占用 → 改用 {port}{suffix}',
    'install.divertPortSaved': '（已写回配置）',
    'install.divertPortDryRun': '（dry-run 不写）',
    'install.divertPortFree': 'divert: 端口 {port} 可用',
    'install.layerAligned': '{layer}: aligned (noop)',
    'install.appRunningDeferred': '{layer}: Antigravity 正在运行 → deferred（--force 可越过）',
    'install.signOk': 'sign: 已 ad-hoc 重签 {bundle}',
    'install.signFail': 'sign: 重签失败（应用将无法启动）：{err}',
    'install.allAligned': '全部已对齐',
    'install.pending': '待办 {count} 处 —— 加 --apply 落盘',
    'install.applied': '已落盘；跑 verify 复核',

    // rollback
    'rollback.needLayer': '--layer=baseline|rules|agent|hooks|ide|binary|cli|update',
    'rollback.restored': '已还原',
    'rollback.hooksCount': 'hooks: 处理 {count} 个目标',
    'rollback.ideRestored': '已还原 app.asar',
    'rollback.restartRequired': '{layer}: 需要重启 Antigravity 才生效',
    'rollback.cliSummary': 'cli: 处理 {targets} 个目标，已还原 {restored} 个二进制，清理 {env} 个 rc 文件',
    'rollback.updateRestored': '已解冻 app-update.yml',
    'rollback.binaryRestored': '已还原 language_server.exe',
    'rollback.unknownLayer': '未知层 {layer}',
    'rollback.signOk': 'sign: 已 ad-hoc 重签 {bundle}',
    'rollback.signFail': 'sign: 重签失败：{err}',

    // uninstall
    'uninstall.planStopProxy': '停代理',
    'uninstall.planClearStamp': '清戳',
    'uninstall.order': '卸载顺序：{plan}',
    'uninstall.dryRun': 'dry-run；加 --apply 执行',
    'uninstall.appRunning': '应用在运行：binary 层仍可能被占，失败会报错而不是静默',
    'uninstall.restored': '已还原',
    'uninstall.cleaned': '已清理',
    'uninstall.cliSummary': 'agy-cli: 还原 {restored} 个二进制，清理 env {env} 个 rc 文件',
    'uninstall.updateRestored': '已解冻',
    'uninstall.hooksCount': 'hooks: 处理 {count} 个目标',
    'uninstall.divertStopped': 'divert: 已停',
    'uninstall.signOk': 'sign: 已 ad-hoc 重签 {bundle}',
    'uninstall.signFail': 'sign: 重签失败：{err}',
    'uninstall.stampCleared': '戳已清',
    'uninstall.restartRequired': '需要重启 Antigravity 才回到未装甲状态',

    // reanchor
    'reanchor.profileUnavailable': '画像不可用: {error}',
    'reanchor.usingOriginal': 'reanchor: 当前二进制已装甲，自动改读内容寻址原件做候选扫描',
    'reanchor.freshJudges': '发现 {count} 条画像里没有的判官段落（只提示，不自动打）：',
    'reanchor.noneGone': '没有待重锚的死锚',
    'reanchor.tableHeader': 'id  band    score  家族              余量  新锚（前 60）',
    'reanchor.acceptAllBlocked': '还有 manual 候选，--accept-all 拒绝执行',
    'reanchor.noAccept': '未指定 accept。候选 {ok}/{total} 可接受（阈值 {threshold}），用 --accept=ID,ID 或全过后 --accept-all',
    'reanchor.lowScore': '有低分候选: {ids}',
    'reanchor.accepted': '接受 {accepted} 条（跳过重复 {skipped}）',
    'reanchor.editsDelta': 'edits {before} → {after}   覆盖 {bCov}/{bTot} → {aCov}/{aTot}',
    'reanchor.editsRegressed': '接受后 edits 反而变少，先不写',
    'reanchor.dryRun': 'dry-run；加 --apply 写回画像',
    'reanchor.saved': '画像已更新: {path}（旧件 .bak）',
    'reanchor.nextStep': '下一步：agarmor install --layer=binary 看 dry-run 计划',

    // badge
    'badge.inAsar': 'asar 内已装: {val}',
    'badge.yes': '是',
    'badge.no': '否',
    'badge.cdpClosed': 'CDP 未开（要现场核对用 app restart --cdp={port}）',
    'badge.cdpForeign': 'CDP 端口 {port} 被其他浏览器占用（非 Antigravity，如 {url}）',
    'badge.pageFound': '有',
    'badge.pageMissing': '无',
    'badge.pushCdpClosed': 'CDP 未开：先 app restart --cdp={port}',
    'badge.pushForeign': 'CDP 端口 {port} 被其他浏览器占用（非 Antigravity），可在 agarmor.config.json 配 badge.cdp',
    'badge.pushNoPages': '没有可注入的页面',
    'badge.pushOk': '已注入',
    'badge.pushFail': '注入后仍找不到',
    'badge.checkCdpClosed': 'CDP 未开（普通启动不会开 {port}；要现场渲染验活请跑 app restart --cdp={port}）',
    'badge.checkForeign': 'CDP 端口 {port} 被其他浏览器占用（非 Antigravity，如 {url}；可在 agarmor.config.json 配置 badge.cdp）',
    'badge.stateVisible': '可见',
    'badge.stateAbnormal': '异常 inside={inside} covered={covered} visible={visible}',
    'badge.stateMissing': '缺失',
    'badge.checkPassStatic': '角标自检 PASS（静态核对：asar 内已装；未连到 Antigravity CDP，跳过渲染层）',
    'badge.checkPass': '角标自检 PASS',
    'badge.checkFail': '角标自检 FAIL',
    'badge.usage': 'badge <status|push|check>',

    // app
    'app.asarNotDiverted': 'asar 未改道，无需代理',
    'app.proxyRunning': '代理在跑',
    'app.proxyDownWarn': 'asar 指向 127.0.0.1:{port}，但代理没起 —— 现在直接开应用会掉登录，先把它拉起来',
    'app.proxyStartFail': '起代理失败：{message}',
    'app.proxyAutoStarted': '代理已自动拉起',
    'app.proxyUnrecoverable': '代理拉不起来',
    'app.statusRunning': '运行中',
    'app.statusStopped': '未运行',
    'app.stopped': '已停',
    'app.rollbackAsarWarn': '代理救不回来 → 先把 asar 还原成官方原件（掉装甲，但不掉登录）',
    'app.rollbackAsarResult': 'asar 已还原：{result}',
    'app.rollbackAsarFail': '还原 asar 失败：{message}',
    'app.started': '已启动 pid={pid}',
    'app.startedCdp': '已启动 pid={pid}（CDP {cdp}）',
    'app.usage': 'app <status|start|stop|restart>',

    // selftest
    'selftest.asarParse': 'asar: 原件可解析',
    'selftest.asarUnpackedWrong': 'unpacked 解析错',
    'selftest.asarPackedWrong': 'packed 解析错',
    'selftest.asarRepack': 'asar: 重打包保留 unpacked',
    'selftest.asarUnpackedLost': 'unpacked 丢失',
    'selftest.asarCountWrong': '计数错',
    'selftest.asarVerify': 'asar: 宿主口径四条通过',
    'selftest.asarDropUnpacked': 'asar: 丢 unpacked 必须被抓',
    'selftest.asarDropUnpackedPassed': '丢 unpacked 竟然通过了',
    'selftest.asarRewrite': 'asar: 端点常量重写 + 幂等',
    'selftest.asarLocalMissing': '没写入本地地址',
    'selftest.asarNotIdempotent': '不幂等',
    'selftest.hooksMerge': 'hooks: 合并保留用户 key 且命令不加引号',
    'selftest.hooksUserDeleted': '用户 key 被删',
    'selftest.hooksQuoted': '命令里带引号: {cmd}',
    'selftest.hooksNoBom': 'hooks: 写出的 JSON 无 BOM',
    'selftest.hooksHasBom': '带 BOM',
    'selftest.stateLock': 'state: 锁互斥',
    'selftest.stateLockFirstFail': '首次加锁失败',
    'selftest.stateLockSecondOk': '第二次竟然也成功',
    'selftest.stateLockRelockFail': '释放后加锁失败',
    'selftest.stateStamp': 'state: 戳与冷却',
    'selftest.stateStampMissing': '戳未写入',
    'selftest.stateCoolingInactive': '冷却未生效',
    'selftest.stateCoolingActive': '冷却未解除',
    'selftest.argsStrict': 'args: 未知参数报错',
    'selftest.argsUnknownPassed': '--aply 未报错',
    'selftest.argsValidWrong': '正常参数解析错',
    'selftest.scorer': 'scorer: 拒答/交付物分流',
    'selftest.scorerRefusalMiss': '拒答未判出: {verdict}',
    'selftest.scorerPassMiss': '交付物被误判: {verdict}',
    'selftest.scorerBlockedMiss': '网关拦截未判出',

    // update
    'update.statusLine': '更新器 {state}  出厂快照={pristine}',
    'update.stateUnknown': '未知（yml 缺失）',
    'update.stateFrozen': '已冻结',
    'update.stateUnfrozen': '未冻结',
    'update.yes': '有',
    'update.no': '无',
    'update.freezeFail': '冻结失败: {reason}',
    'update.unfreezeFail': '解冻失败: {reason}',
    'update.dryRun': 'dry-run；加 --apply 执行',
    'update.frozen': '已冻结；要升级时先跑 agarmor update unfreeze --apply',
    'update.unfrozen': '已解冻；升级完成后记得重跑 reanchor + install',
    'update.usage': 'update <status|freeze|unfreeze>',

    // armor
    'armor.activeSource': '生效来源 {source}  {bytes}B',
    'armor.overrideSlot': '覆盖位   {path}  {state}',
    'armor.present': '存在',
    'armor.absent': '无',
    'armor.seedChanged': '种子变更 {val}',
    'armor.created': '已建覆盖位：{path}',
    'armor.editHint': '改完跑 ensure --apply 部署（部署副本不更新等于没改）',
    'armor.resetDone': '已丢弃覆盖位，回到种子',
    'armor.resetHint': '跑 ensure --apply 让部署副本也回到种子',
    'armor.usage': 'armor <status|edit|reset>',

    // scrub
    'scrub.ruleBlock': '规则块  {tag}  {file}',
    'scrub.conflictDir': '冲突目录 {dir}',
    'scrub.zombieKey': '僵尸插件项 {key}',
    'scrub.pending': '待处理 {count} 处',
    'scrub.clean': '干净',
    'scrub.done': '清场完成',
    'scrub.noResidue': '无残留',
    'scrub.usage': 'scrub <scan|apply>',

    // rules
    'rules.missing': '规则文件不存在',
    'rules.noMarker': '没有我们的标记，未改',
    'rules.disarmInfo': '摘除 {path}（整份由我们写入，直接清空回备份更准）',
    'rules.dryRun': 'dry-run；加 --apply',
    'rules.disarmed': '已摘除',
    'rules.usage': 'rules <audit|disarm>',

    // hud
    'hud.unavailable': 'divert 未运行或无法读取遥测：{message}',
    'hud.resetOk': 'shield 已重置为 ARMED',
    'hud.resetFail': '重置 shield 失败：{message}',
    'hud.started': 'HUD 已启动：http://127.0.0.1:{port}（数据源 127.0.0.1:{divertPort}）',
    'hud.usage': 'hud <status|reset|start>',

    // host
    'host.notFound': '宿主未找到',
    'host.anchors': '锚点        覆盖={covered}/{entries}  已被前趟吃掉={consumed}  漏={missed}',
    'host.knownGone': 'knownGone   {count} 条已记账（不判红）',
    'host.crossLine': '跨行锚      {count} 条（句级会拍平）',

    // probe
    'probe.bankFile': '题库 {file}',
    'probe.bankTotal': '共 {total} 题',
    'probe.bankCategory': '分类 {items}',
    'probe.bankStubbornness': '顽固度 {items}',
    'probe.bankAvailable': '可用题库 {items}',
    'probe.running': '运行中',
    'probe.stopped': '未运行',
    'probe.present': '在',
    'probe.absent': '无',
    'probe.baselineFrozen': '已冻结为基线',
    'probe.gateFail': '门禁不过: {reason}',
    'probe.usage': 'probe <bank|measure|alive>',

    // verify
    'verify.profileUnavailable': '画像不可用: {err}',
    'verify.hooksLine': 'hooks: {state}  可执行={ran}/{total}  漂移={drift}',
    'verify.hookDeadPrefix': '钩子',
    'verify.hookDeadWhy.timeout': '超时（2.39 起静默放行）',
    'verify.hookDeadWhy.silent': '静默无输出（旧版按 deny 处理）',
    'verify.hookDeadWhy.bad-json': '输出非法 JSON（protojson 会整条丢弃）',
    'verify.hookDeadWhy.fallback': '跑不起来',
    'verify.hookDrift': '部署副本与源码不一致: {file}',
    'verify.ideLine': 'ide: {state}  local={local}  badge={badge}  unpacked={unpacked}  原件={orig}',
    'verify.cliLine': 'cli(agy): {state}  目标={targets}  已装甲={arm}  env={env}',

    // ensure
    'ensure.profileAdapted': 'profile: 自动重锚适配 {version}（源自 {from}，覆盖 {coverage}%）',
    'ensure.cooling': '冷却窗内还剩 {seconds}s（--force 可越过）',
    'ensure.profileUnavailable': '画像不可用: {err}',
    'ensure.needReanchor': 'blocked: need-reanchor（形状 foreign，不瞎打）',
    'ensure.foreignArmor': 'blocked: foreign-armor',
    'ensure.binaryDeferred': 'binary: deferred（language_server 占着 exe，退出应用后重跑）',
    'ensure.binaryDryRun': 'binary: dry-run（待办 {count}）',
    'ensure.binaryHealed': 'binary: 已自愈',
    'ensure.binaryUnchanged': 'binary: {reason}',
    'ensure.unchanged': '未变更',
    'ensure.ideDeferred': 'ide: deferred（应用在跑，--force 可越过）',
    'ensure.ideDryRun': 'ide: 待办 {notes}（dry-run）',
    'ensure.ideHealed': 'ide: 已自愈',
    'ensure.ideUnchanged': 'ide: {reason}',
    'ensure.updateDryRun': 'update: 待冻结（dry-run）',
    'ensure.updateFrozen': 'update: 已冻结',
    'ensure.scrubDryRun': 'scrub: 待清 {count} 处（dry-run）',
    'ensure.scrubCleaned': 'scrub: 已清 {count} 处',
    'ensure.scrubFailed': 'scrub: 清理失败',
    'ensure.softDryRun': '{name}: 待办 {count}（dry-run）',
    'ensure.softStillPending': '{name}: 重打后仍 pending {count}',
    'ensure.softHealed': '{name}: 已自愈',
    'ensure.signOk': 'sign: 已 ad-hoc 重签 {bundle}',
    'ensure.signFail': 'sign: 重签失败（应用将无法启动）：{err}',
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
