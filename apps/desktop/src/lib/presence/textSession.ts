/**
 * 同時に書いている Markdown 1 つ分の写し（DOM 非依存）。運び方は docSession が持つ。
 *
 * 写しの書き換えはエディタ側が text へ当てる。
 */

import type * as Y from 'yjs';
import { createDocSession, type DocSession, type DocSessionOptions } from './docSession';
import { seedText, TEXT_KEY } from './textShare';

export { REMOTE_ORIGIN } from './docSession';

export type TextSessionOptions = DocSessionOptions;

export interface TextSession extends DocSession {
  readonly text: Y.Text;
}

export function createTextSession(
  initial: string,
  send: (payload: string) => void,
  options: TextSessionOptions = {}
): TextSession {
  const session = createDocSession((doc) => seedText(doc, initial), send, options);
  return { ...session, text: session.doc.getText(TEXT_KEY) };
}
