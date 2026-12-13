/** Only these reviewed choices can be selected in the app or restored from user settings. */
export const SPEECH_MODELS = ['small.en', 'tiny.en', 'base', 'small'] as const
export type SpeechModel = typeof SPEECH_MODELS[number]

export function isSpeechModel(value: unknown): value is SpeechModel {
  return typeof value === 'string' && SPEECH_MODELS.some((name) => name === value)
}
