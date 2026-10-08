export const meta = {
  name: 'm4b6-simd-design',
  description: 'M4b-6: map + design + per-family ARM64 NEON/FP/crypto -> x86 SSE mapping spec for the AETHER DBT',
  whenToUse: 'Authoritative build spec before implementing SIMD/FP/crypto coverage in aether-translator',
  phases: [
    { title: 'Map', detail: 'parallel deep readers of the translator pipeline + kernel/bionic SIMD usage' },
    { title: 'Mapping', detail: 'one agent per ARM64 SIMD/FP/crypto family -> x86 SSE semantic table' },
    { title: 'Validate', detail: 'adversarial check of the riskiest semantic mappings' },
    { title: 'Synthesize', detail: 'assemble the authoritative build spec' },
  ],
}

// ── Shared ground-truth context handed to every agent ────────────────────────
const CTX = `
AETHER ARM64->x86_64 DBT lives in D:\\AETHER\\aether-translator\\. It is a
TEMPLATE-JIT: integer IR ops lower to ctx-memory load/op/store off R15
(CONTEXT_REG). Key verified facts (cite + re-verify with Read/Grep, do NOT trust
this blindly):
- runtime/context.rs: GuestRegisterFile #[repr(C)]: gpr[31]@0x000, sp@0x0F8,
  pc@0x100, nzcv@0x108, vec[32] as [u64;2]@0x128 (VEC_OFFSET, q0..q31, little
  endian lo/hi). Extended ctx: SYSREG_BASE 0x328, SPILL_BASE 0x528, CTX 0x728.
- HAZARD: context.rs emit_save_prologue/emit_restore_epilogue (~264-302) blind
  save/restore XMM0..15 <-> ctx VEC_OFFSET each block. This will clobber any
  template that keeps the q-registers authoritative in ctx memory. MUST be
  reconciled in the design.
- backend/encode.rs already has an SSE2/SSE4 xmm emitter (~lines 878-1121):
  movdqa/movdqu load+store, paddb/w/d/q, psubb/w/d/q, pmullw, pmulld, pand,
  pandn, por, pxor, pcmpeqb/w/d, pcmpgtb/w/d, pminsb/maxsb/minsw/maxsw/minsd/
  maxsd/minub/maxub/minuw/maxuw/minud/maxud, psllw/d/q-imm, psrlw/d/q-imm,
  psraw/d-imm, addps/subps/mulps/divps/sqrtps, addpd/subpd/mulpd/divpd,
  addss/subss/mulss/divss/sqrtss, addsd/subsd/mulsd/divsd/sqrtsd, pshufb,
  pshufd, punpcklbw/hbw/lwd/hwd/ldq/lqdq, movq_xmm_r64. Helper formers exist:
  emit_sse2_op(prefix,op,dst,src), emit_sse_nopfx_op, emit_sse_f3_op,
  emit_sse_f2_op, emit_sse4_op(esc2,op,dst,src), rex_opt, modrm_rr.
- backend/lower_int.rs: integer template lowering; ReadFpr/WriteFpr currently
  emit UD2 at ~1762; Unimplemented emits UD2 at ~1766. Mirror ReadGpr/WriteGpr
  (~1706) for the vector path.
- decoder/dp_simd_fp.rs: coarse AdvSimd/FpScalar/CryptoAes/CryptoSha decode.
  decoder/mod.rs: DecodedInsn enum. lift/mod.rs: DecodedInsn->IR.
- ir/ops.rs: IR op enum + serialize.rs. ir/serialize.rs must stay in sync.

DESIGN DIRECTION (validate, refine, or rebut with reasons):
Lower every NEON/FP op as a SELF-CONTAINED ctx template using a small set of
FIXED SCRATCH XMMs (e.g. XMM0,XMM1,XMM2 or high regs) reserved out of any GP
allocation: movdqu scratchA <- [R15+0x128+n*16]; <sse op> scratchA, scratchB;
movdqu [R15+0x128+d*16] <- scratchA. ctx stays authoritative between ops so NO
xmm register allocator is needed. This makes each instruction family an
independent lowering fn. The prologue/epilogue XMM blind save/restore must be
dropped or made consistent with this (resolve precisely).

Constraints: no_std, no heap in emitted path, REX/VEX correctness for xmm8..15,
ARM 64-bit-write-zeroes-upper analog for D vs Q (writes to Sd/Dd zero bits
[127:64]/[127:32]). Host tests: 'cargo test --lib' (cargo at
C:\\Users\\VAJRA\\.cargo\\bin on this box).
`

const MAP_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['area', 'summary', 'key_facts', 'file_refs', 'hazards'],
  properties: {
    area: { type: 'string' },
    summary: { type: 'string' },
    key_facts: { type: 'array', items: { type: 'string' } },
    file_refs: { type: 'array', items: { type: 'string' }, description: 'file:line anchors' },
    signatures: { type: 'array', items: { type: 'string' }, description: 'exact fn/enum signatures relevant to implementers' },
    hazards: { type: 'array', items: { type: 'string' } },
    open_questions: { type: 'array', items: { type: 'string' } },
  },
}

const FAMILY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['family', 'priority', 'instructions', 'missing_encoder_helpers', 'new_ir_ops'],
  properties: {
    family: { type: 'string' },
    priority: { type: 'string', enum: ['kernel-early', 'bionic-init', 'later'] },
    instructions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['arm', 'semantics', 'ir_op', 'x86_sequence'],
        properties: {
          arm: { type: 'string', description: 'mnemonic + arrangement, e.g. ADD Vd.4s,Vn.4s,Vm.4s' },
          encoding: { type: 'string', description: 'top-level bitfields (Q,U,size,opcode,Rm,Rn,Rd)' },
          semantics: { type: 'string' },
          ir_op: { type: 'string', description: 'proposed IR op + fields' },
          x86_sequence: { type: 'string', description: 'exact x86 emit calls / instruction sequence (incl. unsigned-compare bias tricks, saturation, D-vs-Q upper-zeroing)' },
          notes: { type: 'string' },
        },
      },
    },
    missing_encoder_helpers: {
      type: 'array',
      items: { type: 'string', description: 'emit_* fn needed + opcode bytes' },
    },
    new_ir_ops: { type: 'array', items: { type: 'string', description: 'IR variant name + fields' } },
    decode_notes: { type: 'string' },
    lift_notes: { type: 'string' },
  },
}

const VALIDATE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['target', 'verdict', 'problems', 'required_fixes'],
  properties: {
    target: { type: 'string' },
    verdict: { type: 'string', enum: ['sound', 'minor-issues', 'flawed'] },
    problems: { type: 'array', items: { type: 'string' } },
    required_fixes: { type: 'array', items: { type: 'string' } },
    confidence: { type: 'string' },
  },
}

// ── Phase 1: Map (parallel deep readers) ─────────────────────────────────────
phase('Map')
const mapTasks = [
  {
    area: 'ir-ops-mechanism',
    p: `Read ir/ops.rs and ir/serialize.rs fully. Document the IR op enum: how a variant is declared, what field types are used (operand/value ids, immediates, sizes), how ReadGpr/WriteGpr/ReadFpr/WriteFpr/ReadFlags/WriteFlags are declared, and EXACTLY what ir/serialize.rs requires when a new variant is added (encode + decode arms, any opcode tag table). Give the implementer a precise recipe + the exact existing signatures to mirror for adding ~10-15 vector/FP IR variants.`,
  },
  {
    area: 'encoder-inventory',
    p: `Read backend/encode.rs (esp. the SSE region ~870-1200). Produce a COMPLETE inventory of existing emit_* xmm helpers (name + what x86 instruction + operand form), the private formers (emit_sse2_op/emit_sse_nopfx_op/emit_sse_f3_op/emit_sse_f2_op/emit_sse4_op/rex_opt/modrm_rr) and how they encode prefixes/REX/ModRM. Then list, by category, the MISSING xmm emitters needed for full NEON+FP+crypto: movd/movq r<->xmm both dirs, movaps/movups load/store, cvtsi2ss/sd, cvttss/sd2si, cvtss2sd/cvtsd2ss, cvtdq2ps/cvtps2dq/cvttps2dq, comiss/ucomiss/comisd/ucomisd, movmskps/pd, pmovmskb, pmaddwd, pmaddubsw, pavgb/w, psadbw, pmuludq, packsswb/packuswb/packssdw/packusdw, shufps, insertps, pinsrb/w/d/q, pextrb/w/d/q, pblendvb, ptest, blendps, roundps/pd/ss/sd, pabsb/w/d, psignb/w/d, pshuflw/pshufhw, movddup, broadcast via pshufd/unpck, AES (aesenc/aesenclast/aesdec/aesdeclast/aesimc/aeskeygenassist), PCLMULQDQ, SHA (sha1rnds4/sha1nexte/sha1msg1/2/sha256rnds2/sha256msg1/2). For each missing one give the opcode bytes (prefix/0F/0F38/0F3A + opcode) so encode.rs additions are mechanical.`,
  },
  {
    area: 'lower-template-pattern',
    p: `Read backend/lower_int.rs end to end focusing on the dispatch match, CONTEXT_REG/R15 usage, SCRATCH register reservation, dest_work/src_in/store_dest helpers, the displacement constants (NZCV_DISP, SP_DISP, PC_DISP and how VEC_OFFSET 0x128 would be addressed), and how ReadGpr/WriteGpr/ReadFpr/WriteFpr are lowered. Define the canonical VECTOR TEMPLATE lowering pattern precisely: which fixed scratch XMMs to reserve, how to movdqu-load q_n/q_m from [R15+0x128+idx*16], emit the op, store q_d back, and how to zero the upper bits for D/S-sized scalar FP results. Identify exactly what new helpers lower needs (e.g. emit_movdqu against R15+disp32 with REX.B for the high base reg).`,
  },
  {
    area: 'context-prologue-hazard',
    p: `Read runtime/context.rs (esp. emit_save_prologue/emit_restore_epilogue ~264-302 and the VMOVDQU helpers ~337-371) and find every caller of these prologue/epilogue emitters (Grep). Determine: does the live dispatch path actually emit the XMM blind save/restore? If a vector op keeps q-registers authoritative in ctx memory, does the epilogue's "save XMM0..15 -> ctx" overwrite them with stale scratch? Decide the correct reconciliation (options: drop XMM half of prologue/epilogue entirely since vector ops are self-contained ctx templates; OR reserve scratch XMMs >15 / keep them out of the save set; OR make ops register-resident). Recommend ONE option with exact code changes and justify it against the template-JIT model. Also confirm the VMOVDQU helpers' REX.B handling for R15 base is correct (note the comment admitting simplification at ~352).`,
  },
  {
    area: 'decoder-simd-tree',
    p: `Read decoder/dp_simd_fp.rs and decoder/mod.rs. Document the CURRENT coarse decode (AdvSimd/FpScalar/CryptoAes/CryptoSha variants + their fields) and where the top-level decoder routes SIMD/FP encodings. Then lay out the FULL ARM64 Advanced-SIMD + scalar-FP + crypto decode tree by encoding group with exact bit positions: AdvSIMD 3-same, 3-different, 2-reg-misc, across-lanes, copy, modified-immediate, shift-by-immediate, table, permute, extract, scalar variants; FP data-processing 1/2/3-source, FP compare, FP conditional compare/select, FP-to/from-int convert, FP immediate; crypto AES, 3-reg SHA, 2-reg SHA. For each group give the discriminator bits an implementer extracts. This is the decode-expansion blueprint.`,
  },
  {
    area: 'lift-dispatch',
    p: `Read lift/mod.rs focusing on how DecodedInsn variants are matched and lowered to IR, how operands/regs/immediates become IR values, how the existing coarse AdvSimd/FpScalar/Crypto arms currently produce Hint/Unimplemented, and the LiftErr surface. Define how new SIMD DecodedInsn forms should be lifted to the new vector/FP IR ops, and whether a new lift/simd.rs submodule is the clean partition. Give the exact lift fn signatures/patterns to mirror.`,
  },
  {
    area: 'regalloc-impact',
    p: `Read regalloc/linear_scan.rs and regalloc/x86_regs.rs. Determine which x86 GPRs are allocatable vs reserved (ALLOCATABLE_GPRS, SCRATCH regs, CONTEXT_REG=R15), and whether the allocator knows anything about XMM registers (it should NOT need to if vector ops are ctx templates). Confirm that reserving fixed scratch XMMs for the vector template requires NO change to linear_scan (since XMMs aren't in the GPR allocation pool), OR identify exactly what must change. Flag any place that assumes only GPRs exist.`,
  },
  {
    area: 'kernel-bionic-simd-usage',
    p: `Determine which ARM64 SIMD/FP/crypto instructions a real ARM64 GKI Linux kernel hits EARLY (before/around reaching userspace /init) and which bionic (Android libc) hits running /init. Use your knowledge of arch/arm64/lib (copy_page.S uses ldp/stp of q registers + 'dc zva'; memcpy/memset are GPR ldp/stp + dc zva; crypto extensions are lazy), arch/arm64 kernel_neon usage, and bionic's NEON memcpy/memset/strlen/strcmp/memchr (__memcpy_aarch64_simd, uses ld1/st1, cmeq, etc.). Produce a PRIORITIZED instruction list in 3 tiers: (1) kernel-early MUST-haves to reach init (q load/store: LDR/STR q, LDP/STP q, LDNP/STNP q, LDUR q; DC ZVA; FMOV/basic FP only if used), (2) bionic-init MUST-haves to run /init's first code (NEON load/store ld1/st1, cmeq/cmhi/cmtst, and/orr/eor/bsl, addv/uminv reductions, dup, ext, basic FP), (3) later (full arithmetic, crypto AES/SHA for dm-verity/keystore). Cite the specific lib routines. This tier list drives implementation order.`,
  },
]
const mapFindings = await parallel(mapTasks.map(t => () =>
  agent(`${CTX}\n\nMAP TASK [${t.area}]: ${t.p}\n\nRead and VERIFY against the real files (cite file:line). Do NOT edit any file. Return findings.`,
    { label: `map:${t.area}`, phase: 'Map', schema: MAP_SCHEMA })
))
const mapDigest = JSON.stringify(mapFindings.filter(Boolean), null, 1).slice(0, 14000)

// ── Phase 2: Per-family ARM->x86 mapping (parallel) ──────────────────────────
phase('Mapping')
const families = [
  { key: 'ldst-simd', title: 'SIMD load/store (LDR/STR/LDP/STP/LDUR/LDNP q,d,s; LD1/ST1 single+multi; DC ZVA)', tier: 'kernel-early' },
  { key: 'int-arith-3same', title: 'NEON int 3-same arithmetic (ADD/SUB/MUL/MLA/MLS/SQADD/UQADD/SQSUB/UQSUB/ABS/NEG/SHADD/SRHADD/UHADD/SABA/UABA/SABD/UABD)', tier: 'bionic-init' },
  { key: 'int-logic', title: 'NEON logical (AND/ORR/EOR/BIC/ORN/BSL/BIT/BIF/MOV/NOT/MVN)', tier: 'bionic-init' },
  { key: 'int-cmp', title: 'NEON compare (CMEQ/CMGT/CMGE/CMHI/CMHS/CMTST + zero-compare forms CMEQ#0/CMGT#0/CMLT#0/CMLE#0/CMGE#0)', tier: 'bionic-init' },
  { key: 'int-minmax-reduce', title: 'NEON min/max/pairwise/reduction (SMIN/UMIN/SMAX/UMAX/ADDP/SMAXP/SMINP/ADDV/UADDLV/SMAXV/UMINV/SADDLP)', tier: 'bionic-init' },
  { key: 'shift', title: 'NEON shifts (SSHL/USHL/SSHR/USHR/SHL/SRSHR/SLI/SRI by reg and by-imm; SHRN/SSHLL/USHLL/XTN widen/narrow)', tier: 'bionic-init' },
  { key: 'copy-perm', title: 'NEON copy/permute (DUP elem+gpr/INS/UMOV/SMOV/EXT/TBL/TBX/ZIP1/2/UZP1/2/TRN1/2/REV16/32/64)', tier: 'bionic-init' },
  { key: 'modimm', title: 'NEON modified immediate (MOVI/MVNI/ORR-imm/BIC-imm/FMOV-vector-imm) + scalar FMOV-imm', tier: 'bionic-init' },
  { key: 'fp-scalar', title: 'Scalar FP data-processing (FADD/FSUB/FMUL/FDIV/FSQRT/FABS/FNEG/FMADD/FMSUB/FNMADD/FMAX/FMIN/FMAXNM/FMINNM, S+D)', tier: 'later' },
  { key: 'fp-vector', title: 'Vector FP (FADD/FSUB/FMUL/FDIV/FSQRT/FMLA/FMLS/FABS/FNEG/FMAX/FMIN, 2S/4S/2D)', tier: 'later' },
  { key: 'fp-cmp-sel', title: 'FP compare/cond (FCMP/FCMPE/FCCMP/FCSEL/FCMEQ/FCMGT/FCMGE/FACGT/FACGE + NZCV side effects)', tier: 'later' },
  { key: 'fp-cvt', title: 'FP convert (SCVTF/UCVTF int->fp, FCVTZS/FCVTZU/FCVTNS/FCVTAS fp->int, FCVT half/single/double, FRINTN/M/P/Z/A/X/I, FMOV reg<->reg + gpr<->fpr)', tier: 'later' },
  { key: 'crypto-aes', title: 'Crypto AES + PMULL (AESE/AESD/AESMC/AESIMC; PMULL/PMULL2 via PCLMULQDQ)', tier: 'later' },
  { key: 'crypto-sha', title: 'Crypto SHA (SHA1C/P/M/H/SU0/SU1; SHA256H/H2/SU0/SU1)', tier: 'later' },
]
const familyResults = await parallel(families.map(f => () =>
  agent(`${CTX}\n\nMAP-PHASE DIGEST (other agents' verified findings, use for IR/encoder/template facts):\n${mapDigest}\n\nFAMILY MAPPING TASK: Produce the complete ARM64->x86_64 SSE lowering table for family: ${f.title}. Default tier=${f.tier} (re-tier individual insns if warranted).\n\nFor EVERY instruction (all common arrangements: 8b/16b/4h/8h/2s/4s/1d/2d and scalar b/h/s/d as applicable):\n- exact ARM semantics (lanes, signedness, saturation, rounding, accumulate, upper-bits zeroing for scalar/D forms)\n- the proposed IR op + fields (prefer a COMPACT parameterized op set, e.g. VecBin{op,size,q,d,n,m}, VecShiftImm{...}, FpBin{op,is_double,...}, VecLoadStore{...}; reuse across the family)\n- the EXACT x86 emit sequence using existing encode.rs helpers where possible, and naming any NEW emit_* helper required (with opcode bytes). Handle the hard cases explicitly: unsigned compare (no PCMPGTU -> bias both operands by sign-bit XOR then PCMPGT), saturating add/sub (PADDS*/PSUBS* exist for 8/16-bit only -> note 32/64-bit needs manual), pairwise/reduction (PHADD or shuffle+add trees), widening (PMOVSX/PMOVZX or punpck), DUP/broadcast (pshufd/pshufb/punpck), MOVI immediate (materialize constant into scratch via GPR->movq or rip-rel const), reductions ADDV (horizontal sum), TBL (pshufb with index, handle out-of-range=0).\n- Verify any encode.rs helper you cite actually exists by reading the file.\n\nAlso list: missing_encoder_helpers, new_ir_ops, decode_notes (discriminator bits for this family), lift_notes. Be exhaustive and correct — this table is implemented verbatim.`,
    { label: `fam:${f.key}`, phase: 'Mapping', schema: FAMILY_SCHEMA })
))
const fams = familyResults.filter(Boolean)
const famDigest = JSON.stringify(fams, null, 0)

// ── Phase 3: Adversarial validation of the riskiest mappings ─────────────────
phase('Validate')
const validateTargets = [
  { t: 'unsigned-compare-and-saturation', focus: 'CMHI/CMHS/UQADD/UQSUB/SQADD/SQSUB/UABD/SABD: verify the bias-XOR unsigned-compare trick is bit-exact, and that 32/64-bit saturating arithmetic (no native PADDUSD) is computed correctly. Find lanes where the proposed x86 sequence gives wrong results.' },
  { t: 'fp-convert-rounding-and-nan', focus: 'SCVTF/UCVTF/FCVTZS/FCVTZU/FCVTNS/FRINTx and FCMP NZCV: verify rounding-mode mapping (ARM FPCR vs x86 MXCSR; FCVTZS=truncate=cvttss2si, FCVTNS=round-to-nearest), out-of-range/NaN saturation semantics (ARM saturates, x86 cvtt gives 0x8000.. -> needs fixup), unsigned conversion above 2^63, and FCMP flag (NZCV) production from COMISS/UCOMISS including unordered=V set.' },
  { t: 'ldst-lane-and-dczva', focus: 'LD1/ST1 single & multiple structures, LDP/STP q (two consecutive q regs), post/pre-index writeback, and DC ZVA (zero a CTR_EL0-sized block): verify addressing, element/lane ordering, writeback register update, and that the software-MMU load/store path (mmu.rs) is used rather than raw host memory. This is the kernel-early gate.' },
  { t: 'prologue-hazard-and-scratch', focus: 'The chosen reconciliation of the prologue/epilogue XMM blind save/restore vs ctx-authoritative template lowering, and the fixed scratch-XMM choice: verify no path leaves stale scratch in ctx, no clobber of live q-regs across a block boundary, and REX.B correctness for the R15 base + xmm8..15 in the movdqu templates.' },
  { t: 'crypto-aes-round-structure', focus: 'AESE (AddRoundKey then SubBytes+ShiftRows) vs x86 AESENC (ShiftRows+SubBytes+MixColumns+XOR key): verify the ARM->x86 AES decomposition is correct (ARM splits AESE/AESMC; x86 fuses) including the key=0 trick and AESIMC/InvMixColumns ordering. Same scrutiny for SHA256H/H2/SU0/SU1 vs x86 sha256rnds2/msg1/msg2.' },
]
const verdicts = await parallel(validateTargets.map(v => () =>
  agent(`${CTX}\n\nProposed family mappings (JSON):\n${famDigest.slice(0, 40000)}\n\nADVERSARIAL VALIDATION TARGET: ${v.t}. Focus: ${v.focus}\n\nYou are a skeptic. Find concrete bugs in the proposed x86 sequences for this target — wrong opcodes, wrong lane width, sign/zero errors, rounding/NaN/saturation mistakes, addressing/writeback errors, clobbered scratch, missing REX. For each, state the exact failing input and the corrected sequence. Default to verdict 'flawed' or 'minor-issues' unless the mapping is provably correct. Verify x86 instruction semantics from your knowledge + any encode.rs bytes.`,
    { label: `val:${v.t}`, phase: 'Validate', schema: VALIDATE_SCHEMA })
))

// ── Phase 4: Synthesize the authoritative build spec ─────────────────────────
phase('Synthesize')
const spec = await agent(
  `${CTX}\n\nYou are the lead compiler engineer. Assemble the AUTHORITATIVE M4b-6 BUILD SPEC for implementing full ARM64 SIMD/FP/crypto coverage in the AETHER DBT, from these verified inputs.\n\nMAP FINDINGS:\n${mapDigest}\n\nFAMILY MAPPING TABLES:\n${famDigest.slice(0, 90000)}\n\nADVERSARIAL VERDICTS (apply every required_fix; if a mapping was judged flawed, correct it in the spec):\n${JSON.stringify(verdicts.filter(Boolean), null, 0).slice(0, 20000)}\n\nProduce a single comprehensive Markdown document with these sections:\n1. Architecture decision: the ctx-template vector lowering model + the resolved prologue/epilogue XMM hazard (state the exact code change) + the fixed scratch-XMM assignment.\n2. New IR ops: the exact compact set of enum variants to add to ir/ops.rs (names + fields), and the matching ir/serialize.rs encode/decode arms.\n3. New encode.rs helpers: the full list of emit_* fns to add, each with opcode bytes and operand form, grouped, deduplicated.\n4. context.rs changes: exact edits for the prologue/epilogue reconciliation + any VEC displacement helpers.\n5. Decoder expansion (decoder/dp_simd_fp.rs): the decode tree with discriminator bits, and the expanded DecodedInsn variants to add.\n6. Lift mapping (lift/simd.rs): DecodedInsn SIMD forms -> new IR ops.\n7. Lower mapping (backend/lower_simd.rs): the per-family lowering, using the corrected x86 sequences from the tables. Include the hard-case recipes (unsigned compare bias, saturation, reductions, fp convert fixups, DC ZVA, AES decomposition).\n8. IMPLEMENTATION ORDER: a dependency-ordered, conflict-free work plan. Foundation first (ir ops, encode helpers, context reconcile, decode/lift/lower scaffolding + dispatch), then one module file per family so they can be built in parallel without merge conflicts, then tests. Map each family to its tier (kernel-early / bionic-init / later) and call out the minimal vertical slice that gets the kernel past its FIRST SIMD instruction.\n9. Test plan: host unit tests ('cargo test --lib') asserting emitted-byte sequences + a semantic round-trip per family.\n\nBe concrete and implementation-ready. Where the validators found bugs, the corrected sequence MUST appear here. This document is implemented verbatim by the next workflow.`,
  { label: 'synthesize-spec', phase: 'Synthesize' }
)

return { spec, mapFindings: mapFindings.filter(Boolean), families: fams, verdicts: verdicts.filter(Boolean) }
