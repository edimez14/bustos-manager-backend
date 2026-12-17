import type { EditorialBlock } from "../content/block-registry";

type Node = {text?:string; content?:Node[]};
function plain(n:Node):string {
  return n.text ?? n.content?.map(plain).join("") ?? "";
}

// Older imports captured the entire article page. Require the complete template
// signature and retain anything written outside the captured sequence.
export function articleBody(blocks:EditorialBlock[]):EditorialBlock[] {
  const nodes=(b:EditorialBlock):Node[] => b.type==="rich-text" ? (b.data.document as Node)?.content ?? [] : [];
  const lines=blocks.flatMap(nodes).map(n=>plain(n).trim());
  const start=lines.findIndex(t=>/^AutorIA Blog$/i.test(t));
  const read=lines.findIndex((t,i)=>i>start && i<=start+5 && /min (DE LECTURA|READ).*BUSTOS ABOGADOS/i.test(t));
  const source=lines.findIndex((t,i)=>i>read && /^(Sobre este recurso|About this resource)$/i.test(t));
  const profile=lines.findIndex((t,i)=>i>source && /^(Sobre|About) Henry Bustos$/i.test(t));
  const end=lines.findIndex((t,i)=>i>profile && /^(Ver perfil de Henry Bustos|View Henry Bustos.s profile|See profile of Henry Bustos)/i.test(t));
  if(start<0 || read<0 || source<=read+1 || profile<0 || end<0 ||
    !lines.slice(source,profile).some(t=>/^(También le podría interesar|You may also be interested in|.*ll be interested\.)/i.test(t)))return blocks;
  let index=0;
  return blocks.map(b=>{
    if(b.type==="hero"){
      const data={...b.data};
      if(!data.eyebrow && lines[start+1].length<=70)data.eyebrow=lines[start+1];
      if(!data.intro && lines[read-1].length<=400)data.intro=lines[read-1];
      return {...b,data};
    }
    if(!nodes(b).length)return b;
    const content=nodes(b).filter(()=>{
      const i=index++;
      return i<start || (i>read && i<source) || i>end;
    });
    return {...b,data:{...b.data,document:{type:"doc",content}}};
  });
}
