import { apiRequest, ApiError } from '@/lib/api-client'
import { UnconfirmedError } from '@/lib/api-error'
import { idempotencyHeader } from '@/lib/idempotency'
import { asRecord, at, listFrom, num, str } from './http'

/**
 * Sends money from a wallet (POST wallet/transfer/{bank_id}/) and always finds out what happened to it.
 *
 * A transfer can go through and still never answer: the bank is slow and the server gives up waiting, or the
 * connection drops. Calling that "failed" gets people paid twice. So when there is no proper answer this looks for
 * the transfer in the wallet, and only a row that wasn't there before sending can be it.
 *
 * Resolves with the response (or one built from the row found, status included), rejects with a normal error when it
 * failed, and with UnconfirmedError when it can't tell. After that one, never offer to send again straight away.
 */
export type SentTransfer = { amount: number; totalDebit: number; accountNumber: string }

const FAILED = /^(FAILED|REJECTED|DECLINED|REVERSED|CANCELLED)$/
const PROCESSING = /^(PROCESSING|PENDING|IN_PROGRESS)$/
const FAILED_MESSAGE = 'This transfer did not go through. Nothing was sent to the beneficiary.'
/** Seconds between looks: a slow bank can take a while to show up. */
const WAITS = [1, 3, 5, 8, 10]

const recentDebits = async (bankId: string) =>
  listFrom(await apiRequest<unknown>(`wallet/${bankId}/?page=1&limit=30&type=DEBIT`), ['results.transactions', 'data.results.transactions', 'results.data']).map(value => {
    const row = asRecord(value)
    return { id: str(row.id), amount: num(row.amount), account: str(row.account_number), status: str(row.status).toUpperCase(), reference: str(row.transaction_id) || str(row.reference) || str(row.id) }
  })

const same = (a: number, b: number) => Math.abs(a - b) < 0.005

/** The transfer's own status, upper case; '' when the answer doesn't carry one. */
export const transferStatus = (response: unknown) => {
  const status = str(at(response, 'data.status')) || str(at(response, 'status'))
  return /^[a-z_]+$/i.test(status) ? status.toUpperCase() : ''
}
export const isProcessing = (response: unknown) => PROCESSING.test(transferStatus(response))

export const sendWalletTransfer = async (bankId: string, body: Record<string, unknown>, sent: SentTransfer): Promise<unknown> => {
  const before = await recentDebits(bankId).then(rows => new Set(rows.map(row => row.id)), () => null)
  try {
    const response = await apiRequest<unknown>(`wallet/transfer/${bankId}/`, { method: 'POST', headers: idempotencyHeader(), body })
    if (FAILED.test(transferStatus(response))) throw new Error(FAILED_MESSAGE)
    return response
  } catch (error) {
    const unanswered = error instanceof UnconfirmedError || (error instanceof ApiError && (error.status >= 500 || error.status === 409))
    if (!unanswered) throw error
    let found: Awaited<ReturnType<typeof recentDebits>>[number] | undefined
    for (const seconds of before ? WAITS : []) {
      await new Promise(resolve => setTimeout(resolve, seconds * 1000))
      const rows = await recentDebits(bankId).catch(() => [])
      found = rows.find(row => !before?.has(row.id) && row.account === sent.accountNumber && (same(row.amount, sent.amount) || same(row.amount, sent.totalDebit))) ?? found
      // Saved before the bank is called, so it can show up while still processing: wait for the result.
      if (found && !PROCESSING.test(found.status)) break
    }
    if (!found) throw new UnconfirmedError({ cause: error })
    if (FAILED.test(found.status)) throw new Error(FAILED_MESSAGE, { cause: error })
    return { data: { transaction_id: found.reference, status: found.status } }
  }
}
