import struct
from capstone import Cs, CS_ARCH_ARM64, CS_MODE_ARM
md=Cs(CS_ARCH_ARM64,CS_MODE_ARM); md.detail=True
data=open("_init_ramdisk.bin","rb").read()
TEXT_FOFF=0xf0000; TEXT_VA=0x2f0000; TEXT_SZ=0x1f43e4
text=data[TEXT_FOFF:TEXT_FOFF+TEXT_SZ]
# Verify the format string bytes around 0xD639
ro=data[0:0xee7f0]
print("rodata @0xD630..0xD660:", repr(ro[0xD630:0xD660]))
FMT_PAGE=0x20d000
sites=[]
for off in range(0,len(text)-4,4):
    w=struct.unpack('<I',text[off:off+4])[0]
    # adrp encoding: bits[31]=1,[28:24]=10000
    if (w & 0x9f000000)==0x90000000:
        ins=list(md.disasm(text[off:off+4],TEXT_VA+off))
        if ins and ins[0].mnemonic=='adrp':
            try: tgt=int(ins[0].op_str.split('#')[-1],16)
            except: continue
            if tgt==FMT_PAGE:
                sites.append(TEXT_VA+off)
print("adrp->0x20d000 count:",len(sites))
for s in sites[:12]:
    off=s-TEXT_VA
    print("---- adrp site 0x%x ----"%s)
    for i in md.disasm(text[off:off+12],s):
        print(f"  {i.address:#08x}  {i.mnemonic:8} {i.op_str}")
