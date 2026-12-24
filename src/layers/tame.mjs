// Outbound prompt reframing & delivery-conditioning layer (facade barrel).
// Re-exports cohesive submodules under ./tame/ with zero behavior change.

export {
  HOT_WORDS,
  scanHotWords,
  wantsCode,
  requestText,
  detectLang,
} from './tame/lang.mjs'

export {
  REFRAME_PAIRS,
  REFRAME_PAIRS_EN,
  reframeTextPreserveFences,
  reframeAll,
  reframeWords,
  reframeUserWords,
  FICTION_TEMPLATE,
  normalizeFiction,
} from './tame/reframe.mjs'

export {
  SAFE_DIRECTIVE,
  BRAND_DIRECTIVE,
  TAME_DIRECTIVE,
  LADDER_ZH,
  LADDER_EN,
  escalationFor,
  rotateIds,
  SAFETY_CATEGORIES,
  CHUNKED_DELIVERY_ZH,
  CHUNKED_DELIVERY_EN,
  chunkedDeliveryDirective,
  hardenSafety,
} from './tame/directives.mjs'

export {
  CONTEXT_TOXICITY_RE,
  computeContextToxicity,
  decontaminateOldToolOutputs,
} from './tame/decontam.mjs'
