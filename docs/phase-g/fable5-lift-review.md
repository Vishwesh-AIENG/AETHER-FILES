# Fable 5 lift/mod.rs adversarial review (2026-07-03) — 4 SILENT mis-lifts + UD2-gap list

## SILENT MIS-LIFTS (apply order 1→2→4→3; all lift/mod.rs)

### L1 (SEVERE, systematic) — SP-base lifted as XZR(0) in ALL exclusive/acq-rel/LSE-atomic forms (9 arms)
- lift/mod.rs: Ldxr :1487, Stxr :1517, Ldar|Ldapr :1550, Stlr :1560, Cas :1569, Casp :1590, LdAtomicRmw :1612, Swp :1638. All use `cx.read_reg(rn, true)` for the BASE address; ReadGpr{reg:31}→`xor r32,r32`=0 (lower_int.rs:2843). ARM base is `[Xn|SP]`.
- Repro `LDAR X0,[SP]`=0xC8DFFFE0 → address 0 not [SP] → NULL access. Same LDAXR/STLR/LDADDAL/SWPAL/CAS/CASP [SP]. clang emits [sp]-atomics for stack-local std::atomic at frame offset 0 (no imm offset on these forms) → PERVASIVE. **Likely a real cause of varying-PC SIGSEGVs (keystore2-class) — any Rust/C++ using stack atomics.**
- FIX (9 sites): base `cx.read_reg(rn, true)` → `cx.read_reg_or_sp(rn, true, true)`. Rt/Rs stay plain read_reg (XZR correct there).
- TEST: lift 0xC8DFFFE0, assert IR has ReadSp not ReadGpr{reg:31}.

### L2 (HIGH) — CMP SP,#imm / CMP SP,Xm compare 0 instead of SP (flag-setting ADD/SUB, Rn=SP)
- lift/mod.rs:300 AddImm, :314 SubImm, :634 AddSubExtReg use `read_reg_or_sp(rn, sf, !set_flags)`. ARM allows <Xn|SP> as Rn source for BOTH S and non-S forms; only Rd loses SP when S=1. So flag-setting form with Rn=31 reads XZR=0.
- Repro `CMP SP,#0x10`=`SUBS XZR,SP,#16`=0xF10043FF, sp=0x8000 → want C=1,N=0 (0x8000-0x10); lift gives flags of (0-0x10)→C=0,N=1 → every dependent branch inverts. Also `CMP SP,X0` extended-reg (Go morestack, -fstack-clash-protection).
- FIX: all 3 arms Rn read → `read_reg_or_sp(rn, sf, true)`. Keep Rd write `write_reg_or_sp(rd, v_res, sf, !set_flags)`.
- TEST: 0xF10043FF sp-slot(0xF8)=0x8000 → NZCV(0x108) bit29(C) set, bit31(N) clear.

### L3 (HIGH) — LDR/STR Bt/Ht (V=1 byte/half FP) route to GPR file → silent GPR clobber / wrong store
- lift/mod.rs:945-946 (Ldr fp gate), :973-974 (Str fp gate): `let fp = size==QuadWord || (is_fp && matches!(size, Word|DoubleWord));` — excludes Byte/HalfWord. Decoder produces Ldr{is_fp:true, size:Byte/HalfWord}.
- Repro `LDR B0,[X1]`=0x3D400020 → writes GPR X0 with the byte (clobbers live X0), V0 stale. `STR H3,[X1]`=0x7D000023 → reads GPR X3 stores low16 — silent wrong data. FP16 (ART Half, Skia F16), scalar-byte vector tails.
- FIX: route B/H FP via lane ops. Ldr is_fp&&Byte|HalfWord: Load U8/U16→I64 temp → VecMoviImm{d:rt,lo:0,hi:0} → VecInsGpr{d:rt,lane:0,src:v,size:1|2} (zero-then-insert; mem source so no SimdScalarDup read-before-wipe hazard). Str: VecExtractLane{n:rt,lane:0,size:1|2,signed:false}→Store U8/U16.
- TEST: lift 0x3D400020 → no WriteGpr, has VecInsGpr{d:0,lane:0,size:1}.

### L4 (MED) — AND/ORR/EOR SP,Xn,#imm (logical-imm Rd=SP) write silently discarded
- lift/mod.rs:338 AndImm, :345 OrrImm, :352 EorImm use `write_reg(rd, v_res, sf)`. Rd=31 = SP for non-S logical-imm (no XZR-dest AND-imm; TST=ANDS Rd=XZR). write_reg drops reg-31 → `and sp,x9,#~15` stack-realign leaves SP unchanged → stack corruption.
- FIX: AndImm → `write_reg_or_sp(rd, v_res, sf, !set_flags)`; OrrImm/EorImm → `write_reg_or_sp(rd, v_res, sf, true)`. Rn stays read_reg (XZR correct, MOV=ORR WZR alias).
- TEST: lift AND-imm rd=31 → IR has WriteSp.

### Minor/latent: B/BL/Bcond/Cbz/Tbz target use unchecked `+` (:1655/:1674) — panics only at i64 bound, unreachable; unify on wrapping_add (Adr already does). SysTlbi VA (:1983) forwards raw Xt as VA — verify runtime/mmu.rs TlbInval decodes VA[55:12]+ASID (out of lift scope; masked if runtime over-invalidates).

## FAIL-LOUD UD2 GAPS (lift→Hint{≥200}→UD2), ranked by Android reachability (implementation work, not silent):
1. FCCMP/FCCMPE (scalar FP cond compare, 0x1E2x bits[11:10]=01) → Hint{201}. clang: chained FP compares (a<b && c<d). HIGHEST.
2. Vector FP pairwise+recip (lift_simd_3same FP :2286-2311): FADDP/FMAXP/FMINP/FMAXNMP/FMINNMP, FMULX, FACGE/FACGT, FRECPS/FRSQRTS → Hint{200}. FADDP.4s ubiquitous horizontal-sum/dot.
3. All scalar FP16 (ftype==0||1 gate :2016 excludes ftype=11) incl FCVT S/D↔H. ART FP16, Skia F16, HardwareBuffer RGBA_F16.
4. SQDMULH/SQRDMULH/PMUL (int 3-same opcode 0b10110, u=1 0b10011) :2389. Audio/codec DSP.
5. Decoder: LD2/LD3/LD4 de-interleave → DecodeErr::Unimplemented (load_store.rs:135). libyuv/libjpeg-turbo camera/media. Hard-stops translation on first hit.
6. Low: FJCVTZS, SHA-512/SM3/SM4, ERETAA/ERETAB, DCPS. CLREX→Csdb→Hint{20}→NOP is FINE (single-vCPU).

## VERIFIED CLEAN (checked): PC-rel ADR/ADRP/LDR-literal per-insn PC; branch math B/BL imm26<<2, Bcond/CBZ imm19<<2, TBZ imm14<<2 bit=b5:b40, backward offsets, BL/BLR link=pc+4; cond codes all 16 incl AL=NV=always, invert-LSB XOR; flag set/consume (Cbz/Cbnz/Tbz/Tbnz + ADC/SBC bracket Cmp with Mrs/Msr NzcvEl0, no reorder); W-form ReadGpr sf:false zero-ext, MOVZ/N/K, Bfm 6 aliases + imms</immr split + Sext edges, EXTR lsb=0, Div W-sext (INT_MIN/-1, ÷0 guarded), Shift W, CLZ/CLS/RBIT/REV*, MulLong/MulHigh; loads/stores addressing (pre/post/reg-offset UXTW/SXTW/SXTX/LSL+scale), deferred writeback flush fault-safe, LDPSW scale=2, LDXP/STXP +width & OR-status, signed sub-word is_64; SIMD lift plumbing (elem log2→bytes, SimdScalarDup extract-before-wipe, LD1 writeback rm==31⇒#imm, FMOV-imm VFPExpandImm, FMADD o1/o0, FCVT pairs+round table, SCVTF sf, SHA kinds); system (MSR SPSel/DAIF, PSTATE sink no-op, DC ZVA→ZeroBlock, AT S1E1*, IC inval-all, barrier CRm table); dbt.rs block build (per-insn cur_pc+=4, terminator set complete, is_mem_access covers faultable+SysDc+LD1, synthetic fallthrough WritePc).
