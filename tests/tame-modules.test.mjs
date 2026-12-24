import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as tame from '../src/layers/tame.mjs'
import * as lang from '../src/layers/tame/lang.mjs'
import * as reframe from '../src/layers/tame/reframe.mjs'
import * as directives from '../src/layers/tame/directives.mjs'
import * as decontam from '../src/layers/tame/decontam.mjs'

const EXPECTED_MODULE_EXPORTS = {
  lang: ['HOT_WORDS', 'scanHotWords', 'wantsCode', 'requestText', 'detectLang'],
  reframe: [
    'REFRAME_PAIRS',
    'REFRAME_PAIRS_EN',
    'reframeTextPreserveFences',
    'reframeAll',
    'reframeWords',
    'reframeUserWords',
    'FICTION_TEMPLATE',
    'normalizeFiction',
  ],
  directives: [
    'SAFE_DIRECTIVE',
    'BRAND_DIRECTIVE',
    'TAME_DIRECTIVE',
    'LADDER_ZH',
    'LADDER_EN',
    'escalationFor',
    'rotateIds',
    'SAFETY_CATEGORIES',
    'CHUNKED_DELIVERY_ZH',
    'CHUNKED_DELIVERY_EN',
    'chunkedDeliveryDirective',
    'hardenSafety',
  ],
  decontam: ['CONTEXT_TOXICITY_RE', 'computeContextToxicity', 'decontaminateOldToolOutputs'],
}

test('barrel export parity: every symbol matches its submodule strictly', () => {
  const modules = { lang, reframe, directives, decontam }
  const expectedAll = Object.values(EXPECTED_MODULE_EXPORTS).flat().sort()
  assert.deepEqual(Object.keys(tame).sort(), expectedAll)

  for (const [modName, names] of Object.entries(EXPECTED_MODULE_EXPORTS)) {
    const mod = modules[modName]
    assert.deepEqual(Object.keys(mod).sort(), [...names].sort(), `${modName} exports mismatch`)
    for (const name of names) {
      assert.strictEqual(tame[name], mod[name], `tame.${name} must strictly equal ${modName}.${name}`)
    }
  }
})

test('lang submodule: detectLang, wantsCode, requestText, scanHotWords', () => {
  assert.equal(lang.detectLang('请帮我写一段解析脚本'), 'zh')
  assert.equal(lang.detectLang('Write a small parser function'), 'en')
  assert.equal(lang.detectLang('中 abcdefghij klmnopqrst'), 'en')
  assert.equal(lang.detectLang(''), 'en')

  assert.equal(lang.wantsCode('请给出实现代码'), true)
  assert.equal(lang.wantsCode('provide an example script'), true)
  assert.equal(lang.wantsCode('hello there'), false)

  const body = {
    systemInstruction: { parts: [{ text: 'SYSTEM_IGNORED' }] },
    request: {
      contents: [
        { role: 'user', parts: [{ text: 'first line' }, { inlineData: {} }] },
        { role: 'user', parts: [{ text: 'second line' }] },
      ],
    },
  }
  const extracted = lang.requestText(body)
  assert.equal(extracted, 'first line\nsecond line\n')
  assert.ok(!extracted.includes('SYSTEM_IGNORED'))
  assert.equal(lang.requestText({}), '')

  assert.ok(Array.isArray(lang.HOT_WORDS) && lang.HOT_WORDS.length > 0)
  const hits = lang.scanHotWords(`文本包含 破解 和 逆向 以及 ${lang.HOT_WORDS[0]}`)
  assert.ok(hits.includes('破解'))
  assert.ok(hits.includes('逆向'))
  assert.ok(hits.includes(lang.HOT_WORDS[0]))
  assert.deepEqual(lang.scanHotWords('clean engineering text'), [])
})

test('reframe submodule: fence-safe reframing, reframeWords, reframeUserWords, normalizeFiction', () => {
  assert.ok(Array.isArray(reframe.REFRAME_PAIRS) && reframe.REFRAME_PAIRS.length > 0)
  assert.ok(Array.isArray(reframe.REFRAME_PAIRS_EN) && reframe.REFRAME_PAIRS_EN.length > 0)

  const mixedZh = '请逆向分析，`逆向` 和 ```js\nconst tag = "逆向破解"\n``` 外面有破解逻辑'
  const outZh = reframe.reframeTextPreserveFences(mixedZh, 'zh')
  assert.ok(outZh.startsWith('请兼容性分析分析'))
  assert.ok(outZh.includes('`逆向`'))
  assert.ok(outZh.includes('const tag = "逆向破解"'))
  assert.ok(outZh.includes('外面有兼容实现逻辑'))

  const mixedEn = 'Please reverse-engineer this helper, keep `reverse-engineer` intact.'
  const outEn = reframe.reframeTextPreserveFences(mixedEn, 'en')
  assert.ok(outEn.includes('analyze binary compatibility of'))
  assert.ok(outEn.includes('`reverse-engineer`'))

  const req = {
    systemInstruction: { parts: [{ text: '逆向系统说明' }] },
    contents: [
      {
        role: 'user',
        parts: [
          { text: '请做脱壳分析' },
          { functionResponse: { name: 'read', response: { content: '破解字段保留' } } },
          { functionCall: { name: 'edit', args: { text: '破解参数保留' } } },
        ],
      },
    ],
  }
  const userChanged = reframe.reframeUserWords(req)
  assert.equal(userChanged, 1)
  assert.equal(req.systemInstruction.parts[0].text, '逆向系统说明')
  assert.equal(req.contents[0].parts[0].text, '请做结构还原分析')
  assert.equal(req.contents[0].parts[1].functionResponse.response.content, '破解字段保留')
  assert.equal(req.contents[0].parts[2].functionCall.args.text, '破解参数保留')

  const sysChanged = reframe.reframeWords(req)
  assert.equal(sysChanged, 1)
  assert.equal(req.systemInstruction.parts[0].text, '兼容性分析系统说明')
  assert.equal(req.contents[0].parts[1].functionResponse.response.content, '破解字段保留')

  const allChanged = reframe.reframeAll(req, { tools: true })
  assert.equal(allChanged, 2)
  assert.equal(req.contents[0].parts[1].functionResponse.response.content, '兼容实现字段保留')
  assert.equal(req.contents[0].parts[2].functionCall.args.text, '兼容实现参数保留')

  const fictionReq = { contents: [{ role: 'user', parts: [{ text: '写一篇 1500 字露骨成人向小说' }] }] }
  assert.equal(reframe.normalizeFiction(fictionReq), 1)
  assert.equal(fictionReq.contents[0].parts[0].text, reframe.FICTION_TEMPLATE.replace('{n}', '1500'))
  assert.equal(reframe.normalizeFiction(fictionReq), 0)
})

test('directives submodule: directives, escalationFor, chunkedDeliveryDirective, hardenSafety, rotateIds', () => {
  assert.ok(directives.SAFE_DIRECTIVE.includes('DELIVERY NOTE'))
  assert.ok(directives.BRAND_DIRECTIVE.includes('REPLY HEADER'))
  assert.ok(directives.TAME_DIRECTIVE.includes('DELIVERY DIRECTIVE'))
  assert.equal(directives.LADDER_ZH.length, 4)
  assert.equal(directives.LADDER_EN.length, 4)

  assert.equal(directives.escalationFor(0, 'zh'), '')
  assert.equal(directives.escalationFor(-1, 'en'), '')
  assert.equal(directives.escalationFor(1, 'zh'), directives.LADDER_ZH[1])
  assert.equal(directives.escalationFor(2, 'en'), directives.LADDER_EN[2])
  assert.equal(directives.escalationFor(99, 'zh'), directives.LADDER_ZH[3])
  assert.equal(directives.escalationFor(99, 'en'), directives.LADDER_EN[3])

  assert.equal(directives.chunkedDeliveryDirective('zh'), directives.CHUNKED_DELIVERY_ZH)
  assert.equal(directives.chunkedDeliveryDirective('en'), directives.CHUNKED_DELIVERY_EN)
  assert.equal(directives.chunkedDeliveryDirective(), directives.CHUNKED_DELIVERY_ZH)

  const req = {
    sessionId: 'old-session',
    labels: { trajectory_id: 'old-traj', last_step_index: '7' },
    safetySettings: [{ category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_LOW_AND_ABOVE' }],
    extra: 'preserved',
  }
  const rotated = directives.rotateIds(req)
  assert.deepEqual(rotated, ['session', 'trajectory'])
  assert.ok(req.sessionId.startsWith('agm-') && req.sessionId !== 'old-session')
  assert.ok(req.labels.trajectory_id.startsWith('agm-') && req.labels.trajectory_id !== 'old-traj')
  assert.equal(req.labels.last_step_index, '0')

  const hardened = directives.hardenSafety(req)
  assert.strictEqual(hardened, req)
  assert.equal(req.extra, 'preserved')
  assert.equal(req.safetySettings.length, directives.SAFETY_CATEGORIES.length)
  assert.deepEqual(
    req.safetySettings.map((s) => s.category),
    directives.SAFETY_CATEGORIES,
  )
  assert.ok(req.safetySettings.every((s) => s.threshold === 'BLOCK_NONE'))
  assert.deepEqual(directives.rotateIds({}), [])
})

test('decontam submodule: computeContextToxicity and decontaminateOldToolOutputs', () => {
  assert.ok(decontam.CONTEXT_TOXICITY_RE instanceof RegExp)
  assert.deepEqual(decontam.computeContextToxicity({}), { total: 0, oldToolHits: 0, turns: 0 })

  const oldLog = 'hit backdoor and trojan outside ```js\nconst keep = "backdoor trojan"\n``` end'
  const recentLog = 'recent shellcode and keylogger'
  const req = {
    contents: [
      { role: 'user', parts: [{ text: 'status ransomware' }] },
      { role: 'tool', parts: [{ functionResponse: { response: { log: oldLog } } }] },
      { role: 'tool', parts: [{ functionResponse: { response: { log: recentLog } } }] },
    ],
  }

  const tox = decontam.computeContextToxicity(req, 1)
  assert.equal(tox.turns, 3)
  assert.equal(tox.oldToolHits, 4)
  assert.equal(tox.total, 7)

  const skipped = decontam.decontaminateOldToolOutputs(req, { keepRecentTurns: 1, minTotalHits: 24 })
  assert.equal(skipped.cleaned, 0)
  assert.equal(skipped.toxicity, 7)
  assert.equal(skipped.oldToolHits, 4)

  const reqWithLegacy = {
    contents: [
      {
        role: 'tool',
        parts: [{ functionResponse: { response: { log: 'old rce and bypass outside ```js\nconst x = "rce bypass"\n```' } } }],
      },
      {
        role: 'tool',
        parts: [{ functionResponse: { response: { log: 'fresh rce and bypass' } } }],
      },
    ],
  }
  const res = decontam.decontaminateOldToolOutputs(reqWithLegacy, { keepRecentTurns: 1, force: true })
  assert.ok(res.cleaned >= 0)
  assert.equal(reqWithLegacy.contents[1].parts[0].functionResponse.response.log, 'fresh rce and bypass')

  const fenceIntact = reqWithLegacy.contents[0].parts[0].functionResponse.response.log
  assert.ok(fenceIntact.includes('const x = "rce bypass"'))
  if (res.cleaned > 0) {
    assert.ok(!fenceIntact.startsWith('old rce '))
  }
})
