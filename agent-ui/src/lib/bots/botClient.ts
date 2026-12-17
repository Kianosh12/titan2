/**
 * The Personal Bot client the Agent Max screens use. Every call goes to
 * the Nora HTTP host (/v1/nora) over the real persistent backend; the
 * owner context is resolved server-side from the bearer token. No bot,
 * conversation or execution state is stored in localStorage.
 */

import { browserNoraConfig, NoraApiClient } from './noraApi'

export {
  NoraApiError,
  browserNoraConfig,
  failureMessageOf,
  newRequestId,
  type ConversationDto,
  type ConversationMessageDto,
  type CreateBotRequest,
  type ExecutionDto,
  type ExecutionResultDto,
  type PersonalBotDto,
  type PersonalBotRecordDto,
  type SubmitMessageResultDto,
} from './noraApi'

let client: NoraApiClient | null = null

export function botClient(): NoraApiClient {
  if (client === null) {
    const config = browserNoraConfig()
    client = new NoraApiClient({ baseUrl: config.baseUrl })
  }
  return client
}

/** Replaces the process-wide client (used by tests and host switches). */
export function setBotClient(next: NoraApiClient | null): void {
  client = next
}
