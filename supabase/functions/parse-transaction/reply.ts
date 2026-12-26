// شكل كل رد يراه الاختصار والودجيت، وشكل كل عطل يدخل السجل
export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } })

export const refuse = (message: string, reason: string, status = 200) => json({ ok: false, message, reason }, status)

/** رسالة الاتصال المقطوع تحمل رابط الاستعلام، وفيه المبلغ ورقم المستخدم: لا يدخل السجل. */
export function logProblem(tag: string, problem: unknown): void {
  const message = (problem as { message?: unknown } | null)?.message ?? problem
  console.error(`[${tag}] ${String(message).replace(/https?:\/\/[^\s)]+/g, "<url>")}`)
}
