import {describe,it,expect} from 'vitest'
import {detailProfiles,detailScale,detailSources,resolveDetails} from './textureDetail'
import type {RigPart,MeshRig} from './types'
import {resolveActiveParts} from './skinning'

const p={id:'lashes',file:'base.png',hd_file:'hi/base.png',bounds:[20,10,43,38],
  variants:{closed:'blink.png'},hd_variants:{closed:'hi/blink.png'},underlay_file:'pad.png'} as unknown as RigPart

describe('optional high density artwork',()=>{
  it('matches exact and rounded UV rectangles and rejects low or distorted images',()=>{
    expect(detailScale([43,38],172,152)).toBe(4)
    expect(detailScale([40,30],93,69)).toBeCloseTo(2.3)
    expect(detailScale([40,30],93,73)).toBe(0)
    expect(detailScale([40,30],40,30)).toBe(0)
  })
  it('falls back per variant and uses the texture actually drawn for eyelid landmarks',()=>{
    const s=detailSources([p])
    const {files,stats}=resolveDetails(s,new Map([['hi/base.png',[172,152]],['hi/blink.png',[80,152]]]))
    expect(stats).toEqual({total:2,loaded:1,maxScale:4})
    expect(files.has('blink.png')).toBe(false)
    const profiles=new Map([['base.png',1],['blink.png',2],['hi/base.png',3]])
    const hd=detailProfiles(profiles,files)
    expect(hd.get('base.png')).toBe(3)
    expect(hd.get('blink.png')).toBe(2)
    expect(profiles.get('base.png')).toBe(1)
    expect(resolveDetails(s,new Map()).stats.loaded).toBe(0)
  })
  it('allows a single high density variant and rejects unsafe files',()=>{
    const s=detailSources([{...p,hd_file:'../private.png'}])
    expect([...s.keys()]).toEqual(['blink.png'])
  })
  it('drops the base art on a slot swap',()=>{
    const rig={parts:[p],slot_groups:[{id:'costume',default_option:'alt',options:[
      {id:'alt',parts:{lashes:{file:'other.png'}}}
    ]}],active_slots:{costume:'alt'}} as unknown as MeshRig
    const active=resolveActiveParts(rig)
    expect(active[0].file).toBe('other.png')
    expect(active[0].hd_file).toBeUndefined()
    expect(active[0].underlay_file).toBeUndefined()
    expect(detailSources(active).has('other.png')).toBe(false)
  })
})
