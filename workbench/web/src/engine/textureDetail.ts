import type {MeshRig,RigPart,Vec2} from "./types"

export type DetailSource = {file:string, logical:Vec2}

/** Resolve by *source file*, including closed/open artwork after the skinning pass.
 * A replacement costume must never pick up the previous option's detail image. */
export function detailSources(parts:RigPart[],slots:MeshRig["slot_groups"]=[]) {
  const sources=new Map<string,DetailSource>()
  function add(file:string,detail:string|undefined,bounds:RigPart["bounds"]) {
    if(!file || !detail || detail===file || /[\\:]/.test(detail) ||
       detail.split("/").some(s=>!s || s==="." || s===".."))return
    sources.set(file,{file:detail,logical:[bounds[2],bounds[3]]})
  }
  for(const p of parts){
    add(p.file,p.hd_file,p.bounds)
    for(const [key,file] of Object.entries(p.variants))add(file,p.hd_variants?.[key],p.bounds)
  }
  for(const group of slots??[])for(const option of group.options)
    for(const [id,ov] of Object.entries(option.parts)){
      const part=parts.find(p=>p.id===id)
      if(part && ov.file)add(ov.file,ov.hd_file,ov.bounds??part.bounds)
    }
  return sources
}

/** Permit rounding to texels at crop boundaries, never change the UV aspect. */
export function detailScale([w,h]:Vec2,width:number,height:number) {
  if(!(w>0 && h>0 && width>w && height>h))return 0
  if(Math.abs(width*h-height*w)>Math.max(w,h))return 0
  return Math.min(width/w,height/h)
}

export function resolveDetails(sources:Map<string,DetailSource>,sizes:Map<string,Vec2>) {
  const files=new Map<string,string>()
  let maxScale=0
  for(const [base,source] of sources){
    const size=sizes.get(source.file)
    const scale=size && detailScale(source.logical,...size)
    if(scale){
      files.set(base,source.file)
      maxScale=Math.max(maxScale,scale)
    }
  }
  return {files,stats:{loaded:files.size,total:sources.size,maxScale}}
}

export function detailProfiles<T>(profiles:Map<string,T>,files:Map<string,string>) {
  const selected=new Map(profiles)
  for(const [base,file] of files){
    const profile=profiles.get(file)
    if(profile)selected.set(base,profile)
  }
  return selected
}
