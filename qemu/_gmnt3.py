import struct
from capstone import Cs, CS_ARCH_ARM64, CS_MODE_ARM
md=Cs(CS_ARCH_ARM64,CS_MODE_ARM); md.detail=True
data=open("_init_ramdisk.bin","rb").read()
TEXT_FOFF=0xf0000; TEXT_VA=0x2f0000; TEXT_SZ=0x1f43e4
text=data[TEXT_FOFF:TEXT_FOFF+TEXT_SZ]
def dis(off,n): return list(md.disasm(text[off:off+n*4],TEXT_VA+off))
# find adrp->0x20d000 ; add #0x639
site=None
for off in range(0,len(text)-8,4):
    ins=dis(off,2)
    if len(ins)==2 and ins[0].mnemonic=='adrp' and '#0x20d000' in ins[0].op_str \
       and ins[1].mnemonic=='add' and '#0x639' in ins[1].op_str:
        site=TEXT_VA+off; print("FMT-load (sscanf fmt) @ 0x%x"%site); break
if site:
    off=site-TEXT_VA
    # function start: back up to prologue
    start=off
    for b in range(off,max(0,off-0x300),-4):
        ins=dis(b,1)
        if ins and ins[0].mnemonic in('stp','sub') and ('x29' in ins[0].op_str or ('sp, sp' in ins[0].op_str)):
            # prefer stp x29
            if 'x29' in ins[0].op_str: start=b; break
    print("=== getmntent_r @ 0x%x ==="%(TEXT_VA+start))
    end=off+0x30
    blsscanf=None
    for i in md.disasm(text[start:end],TEXT_VA+start):
        m=''
        if i.address==site: m=' <== fmt'
        if i.mnemonic=='bl':
            m=' <== BL sscanf'; blsscanf=int(i.op_str.replace('#',''),16)
        print(f"  {i.address:#08x}  {i.mnemonic:8} {i.op_str}{m}")
    print("\nsscanf/vfscanf target =", hex(blsscanf) if blsscanf else "?")
