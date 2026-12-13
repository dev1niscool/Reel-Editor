// Actions stored on project chat messages.
export type ChatAction =
  | 'open-cut'
  | 'open-captions'
  | 'open-music'
  | 'open-broll'
  | 'open-cover'
  | 'open-post'
  | 'open-editor'
  | 'connect'
  /** "Remember this for next time?" on a My style suggestion (the message's `suggestion`). */
  | 'remember-yes'
  | 'remember-no'

export const ACTION_LABELS: Record<ChatAction, string> = {
  'open-cut': 'Open the cut',
  'open-captions': 'Open subtitle settings',
  'open-music': 'Open music',
  'open-broll': 'Open pictures',
  'open-cover': 'Open cover',
  'open-post': 'Open post caption',
  'open-editor': 'Edit it myself',
  connect: 'Connect ChatGPT',
  'remember-yes': 'Yes, remember it',
  'remember-no': 'No, just this video'
}
