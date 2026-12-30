import { z } from 'zod'

export const chat = z.strictObject({
  model: z.literal('support'),
  messages: z.array(z.strictObject({
    role: z.literal('user'),
    content: z.string().trim().min(1).max(2048)
  })).length(1),
  stream: z.literal(true)
})
export type Chat = z.infer<typeof chat>

