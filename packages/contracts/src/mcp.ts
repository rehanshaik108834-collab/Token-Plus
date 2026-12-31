import {z} from 'zod'

export const identity=z.strictObject({org:z.uuid(),project:z.uuid(),customer:z.string().regex(/^[a-f0-9]{64}$/)})
export const readOrder=identity.extend({demo:z.literal(true).optional()})
export const refund=z.strictObject({order:z.uuid(),amount:z.number().int().min(1).max(75000),
  reason:z.enum(['damaged','duplicate','returned'])})
export const submission=identity.extend({...refund.shape,operation:z.uuid(),attempt:z.number().int().min(1).max(2),expires:z.number().int()})
export type Tools=Record<string,z.ZodObject>
const rpc=z.object({jsonrpc:z.literal('2.0'),id:z.union([z.string(),z.number().int()]).optional(),
  method:z.string(),params:z.unknown().optional()})
const call=z.object({name:z.string(),arguments:z.record(z.string(),z.unknown()).default({})})

// Stateless MCP over Streamable HTTP. The caller authenticates before dispatch.
export async function mcp(input:unknown,tools:Tools,invoke:(name:string,args:any)=>Promise<unknown>){
  const parsed=rpc.safeParse(input)
  const id=parsed.data?.id
  const error=(code:number,message:string)=>({jsonrpc:'2.0',id:id??null,error:{code,message}})
  const reply=(result:unknown)=>({jsonrpc:'2.0',id,result})
  if(!parsed.success) return error(-32600,'Invalid request')
  const {method,params}=parsed.data
  if(id===undefined) return
  if(method==='initialize') return reply({protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'token-plus',version:'1.0.0'}})
  if(method==='ping') return reply({})
  if(method==='tools/list') return reply({tools:Object.entries(tools).map(([name,s])=>({name,inputSchema:z.toJSONSchema(s,{target:'draft-7'})}))})
  if(method!=='tools/call') return error(-32601,'Unsupported method')
  const tool=call.safeParse(params)
  if(!tool.success||!Object.hasOwn(tools,tool.data.name)) return error(-32602,'Tool unavailable')
  const args=tools[tool.data.name].safeParse(tool.data.arguments)
  if(!args.success) return error(-32602,'Invalid arguments')
  const data=await invoke(tool.data.name,args.data)
  return reply({content:[{type:'text',text:JSON.stringify(data)}],structuredContent:data})
}
