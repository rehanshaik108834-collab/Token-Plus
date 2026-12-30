import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto'
import {readFile} from 'node:fs/promises'

export type Provider='groq'|'gemini'

// Authenticate the destination together with the encrypted value.
const context=(org:string,provider:Provider)=>
  Buffer.from(JSON.stringify(['token-plus','provider-key','v1',org.toLowerCase(),provider]))

export class Vault {
  readonly #key:Buffer
  constructor(key:Buffer){
    if(key.length!==32) throw Error('Expected a 32-byte vault key')
    this.#key=Buffer.from(key)
  }

  seal(org:string,provider:Provider,value:string){
    const nonce=randomBytes(12)
    const cipher=createCipheriv('aes-256-gcm',this.#key,nonce)
    cipher.setAAD(context(org,provider))
    const encrypted=Buffer.concat([cipher.update(value,'utf8'),cipher.final()])
    return 'v1.'+Buffer.concat([nonce,cipher.getAuthTag(),encrypted]).toString('base64url')
  }

  open(org:string,provider:Provider,envelope:string){
    const raw=Buffer.from(envelope.slice(3),'base64url')
    if(raw.length<=28 || 'v1.'+raw.toString('base64url')!==envelope)
      throw Error('Invalid credential envelope')
    const decipher=createDecipheriv('aes-256-gcm',this.#key,raw.subarray(0,12),{authTagLength:16})
    decipher.setAAD(context(org,provider))
    decipher.setAuthTag(raw.subarray(12,28))
    return Buffer.concat([decipher.update(raw.subarray(28)),decipher.final()]).toString('utf8')
  }
}

export async function loadVault(path?:string){
  if(!path) return undefined
  return new Vault(await readFile(path))
}
