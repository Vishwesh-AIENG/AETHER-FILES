import struct
from capstone import Cs, CS_ARCH_ARM64, CS_MODE_ARM
md=Cs(CS_ARCH_ARM64,CS_MODE_ARM); md.detail=True
data=open("_init_ramdisk.bin","rb").read()
# LOAD1: file 0xf0000 -> VA 0x2f0000 size 0x1f43e4 (text)
TEXT_FOFF=0xf0000; TEXT_VA=0x2f0000; TEXT_SZ=0x1f43e4
text=data[TEXT_FOFF:TEXT_FOFF+TEXT_SZ]
def va2off(va): return va-TEXT_VA
FMT_VA=0x20d63a; FMT_PAGE=FMT_VA & ~0xfff   # 0x20d000
# scan for adrp xN,#0x20d000 ; add xN,xN,#0x63a
hits=[]
for off in range(0,len(text)-8,4):
    w0=struct.unpack('<I',text[off:off+4])[0]
    w1=struct.unpack('<I',text[off+4:off+8])[0]
    va=TEXT_VA+off
    insns=list(md.disasm(text[off:off+8],va))
    if len(insns)<2: continue
    a,b=insns[0],insns[1]
    if a.mnemonic=='adrp' and b.mnemonic=='add':
        # check adrp target page == FMT_PAGE and add imm == 0x63a
        try:
            tgt=int(a.op_str.split('#')[-1],16)
        except: continue
        if tgt==FMT_PAGE and ('#0x63a' in b.op_str):
            hits.append(va)
print("format-string ADRP+ADD sites:",[hex(h) for h in hits])
# disasm getmntent_r around the first hit (back up to find function start by stp x29 prologue)
if hits:
    site=hits[0]; off=va2off(site)
    # back up to nearest 'stp x29, x30' (function prologue) within 0x200 bytes
    start=off
    for b in range(off,max(0,off-0x400),-4):
        ins=list(md.disasm(text[b:b+4],TEXT_VA+b))
        if ins and ins[0].mnemonic=='stp' and 'x29' in ins[0].op_str and '[sp' in ins[0].op_str:
            start=b; break
    print("\n=== getmntent_r @ 0x%x (prologue) ; fmt-load @ 0x%x ===" % (TEXT_VA+start, site))
    for i in md.disasm(text[start:off+0x40], TEXT_VA+start):
        mark=' <== fmt' if i.address==site else (' <== BL' if i.mnemonic=='bl' else '')
        print(f"  {i.address:#08x}  {i.mnemonic:8} {i.op_str}{mark}")
