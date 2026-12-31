// Offline fixtures. Unstated or vague portions remain unknown.
const numbers:Record<string,string>={one:'1',two:'2',three:'3',four:'4',five:'5',six:'6',half:'0.5',a:'1',an:'1'}
export function extract(text:string,extended:boolean){
  const input=text.toLowerCase().trim().replace(/[.!]+$/,'').replace(/^i (?:ate|had) /,'')
    .replace(/\b(\d+(?:\.\d+)?)(ml|g)\b/g,'$1 $2')
    .replace(/\b(\d+|one|two|three|four|five|six) and a half\b/g,(_,base)=>String(Number(numbers[base]??base)+0.5))
    .replace(/\b(\d+)\s*x\s+/g,'$1 ')
  const parts=input.split(/\s*(?:[,;]|\band\b|\bwith\b|&|\+)\s*/).filter(Boolean)
  return parts.map(part=>{
    const words=part.trim()
      .replace(/^([a-z ]+) (\d+(?:\.\d+)?) (g|grams?|ml)$/,'$2 $3 $1')
      .replace(/^(?:a few|a little|a handful of|some|several|few|about) /,'').split(/\s+/)
    let quantity=extended&&Object.hasOwn(numbers,words[0])?numbers[words[0]]:undefined
    if(/^\d{1,4}(?:\.\d{1,2})?$/.test(words[0])&&Number(words[0])>0) quantity=words[0]
    if(quantity||Object.hasOwn(numbers,words[0])) words.shift()
    const size=/^(small|medium|large)$/.test(words[0])?words.shift():undefined
    const unit=words.length>1&&/^(cups?|bowls?|slices?|pieces?|plates?|g|grams?|ml|tbsp|tsp|glass|glasses|servings?)$/.test(words[0])?words.shift():undefined
    if(unit&&words[0]==='of') words.shift()
    if(size&&!unit) words.unshift(size)
    return {name:words.join(' '),portion:quantity?[quantity,unit&&size,unit].filter(Boolean).join(' '):null}
  })
}
