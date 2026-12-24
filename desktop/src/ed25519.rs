//! Minimal RFC 8032 Ed25519 signature verifier and Base64 decoder (zero external crates).
//!
//! Used by the desktop updater (`updater.rs`) to verify signed release manifests from
//! `gubimgalicia/VisorGuBIMGal` (stable) and `NickNunes26/VisorGuBIMGal` (beta) without
//! adding any third-party cryptography crates to `desktop/Cargo.lock`.

/// Decodes standard Base64 (with or without `=` padding, ignoring ASCII whitespace).
pub fn base64_decode(input: &str) -> Option<Vec<u8>> {
    let mut vals = Vec::with_capacity(input.len());
    let mut saw_pad = false;
    for b in input.bytes() {
        if b.is_ascii_whitespace() {
            continue;
        }
        if b == b'=' {
            saw_pad = true;
            continue;
        }
        if saw_pad {
            return None;
        }
        let v = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        };
        vals.push(v);
    }
    if vals.len() % 4 == 1 {
        return None;
    }
    let mut out = Vec::with_capacity((vals.len() * 3) / 4);
    let mut i = 0;
    while i + 4 <= vals.len() {
        let n = ((vals[i] as u32) << 18)
            | ((vals[i + 1] as u32) << 12)
            | ((vals[i + 2] as u32) << 6)
            | (vals[i + 3] as u32);
        out.push((n >> 16) as u8);
        out.push((n >> 8) as u8);
        out.push(n as u8);
        i += 4;
    }
    match vals.len() - i {
        0 => {}
        2 => {
            if vals[i + 1] & 0x0f != 0 {
                return None;
            }
            let n = ((vals[i] as u32) << 18) | ((vals[i + 1] as u32) << 12);
            out.push((n >> 16) as u8);
        }
        3 => {
            if vals[i + 2] & 0x03 != 0 {
                return None;
            }
            let n = ((vals[i] as u32) << 18)
                | ((vals[i + 1] as u32) << 12)
                | ((vals[i + 2] as u32) << 6);
            out.push((n >> 16) as u8);
            out.push((n >> 8) as u8);
        }
        _ => return None,
    }
    Some(out)
}

/// Verifies an RFC 8032 Ed25519 signature (`64` bytes) over `message` with a `32`-byte public key.
/// Enforces canonical encodings (`S < L`, canonical `R` and `A`, rejects small-order public keys).
pub fn verify(public_key: &[u8; 32], message: &[u8], signature: &[u8; 64]) -> bool {
    let mut r_bytes = [0u8; 32];
    let mut s_bytes = [0u8; 32];
    r_bytes.copy_from_slice(&signature[..32]);
    s_bytes.copy_from_slice(&signature[32..]);

    // RFC 8032 §5.1.7: S must be strictly less than the group order L.
    if !scalar_is_canonical(&s_bytes) {
        return false;
    }

    let Some(a_point) = ExtendedPoint::from_bytes(public_key) else {
        return false;
    };
    // Reject identity / low-order public keys.
    if a_point.mul_by_cofactor().is_identity() {
        return false;
    }

    let Some(r_point) = ExtendedPoint::from_bytes(&r_bytes) else {
        return false;
    };

    let mut hasher = Sha512::new();
    hasher.update(&r_bytes);
    hasher.update(public_key);
    hasher.update(message);
    let digest = hasher.finalize();
    let k_bytes = scalar_reduce_64(&digest);

    let base = ExtendedPoint::basepoint();
    let lhs = base.scalar_mul(&s_bytes);
    let rhs = r_point.add(&a_point.scalar_mul(&k_bytes));
    lhs.equals(&rhs)
}

// ------------------------------------------------------------------------------------------
// FIPS 180-4 SHA-512

struct Sha512 {
    state: [u64; 8],
    buf: [u8; 128],
    buf_len: usize,
    total_bytes: u128,
}

impl Sha512 {
    const K: [u64; 80] = [
        0x428a2f98d728ae22, 0x7137449123ef65cd, 0xb5c0fbcfec4d3b2f, 0xe9b5dba58189dbbc,
        0x3956c25bf348b538, 0x59f111f1b605d019, 0x923f82a4af194f9b, 0xab1c5ed5da6d8118,
        0xd807aa98a3030242, 0x12835b0145706fbe, 0x243185be4ee4b28c, 0x550c7dc3d5ffb4e2,
        0x72be5d74f27b896f, 0x80deb1fe3b1696b1, 0x9bdc06a725c71235, 0xc19bf174cf692694,
        0xe49b69c19ef14ad2, 0xefbe4786384f25e3, 0x0fc19dc68b8cd5b5, 0x240ca1cc77ac9c65,
        0x2de92c6f592b0275, 0x4a7484aa6ea6e483, 0x5cb0a9dcbd41fbd4, 0x76f988da831153b5,
        0x983e5152ee66dfab, 0xa831c66d2db43210, 0xb00327c898fb213f, 0xbf597fc7beef0ee4,
        0xc6e00bf33da88fc2, 0xd5a79147930aa725, 0x06ca6351e003826f, 0x142929670a0e6e70,
        0x27b70a8546d22ffc, 0x2e1b21385c26c926, 0x4d2c6dfc5ac42aed, 0x53380d139d95b3df,
        0x650a73548baf63de, 0x766a0abb3c77b2a8, 0x81c2c92e47edaee6, 0x92722c851482353b,
        0xa2bfe8a14cf10364, 0xa81a664bbc423001, 0xc24b8b70d0f89791, 0xc76c51a30654be30,
        0xd192e819d6ef5218, 0xd69906245565a910, 0xf40e35855771202a, 0x106aa07032bbd1b8,
        0x19a4c116b8d2d0c8, 0x1e376c085141ab53, 0x2748774cdf8eeb99, 0x34b0bcb5e19b48a8,
        0x391c0cb3c5c95a63, 0x4ed8aa4ae3418acb, 0x5b9cca4f7763e373, 0x682e6ff3d6b2b8a3,
        0x748f82ee5defb2fc, 0x78a5636f43172f60, 0x84c87814a1f0ab72, 0x8cc702081a6439ec,
        0x90befffa23631e28, 0xa4506cebde82bde9, 0xbef9a3f7b2c67915, 0xc67178f2e372532b,
        0xca273eceea26619c, 0xd186b8c721c0c207, 0xeada7dd6cde0eb1e, 0xf57d4f7fee6ed178,
        0x06f067aa72176fba, 0x0a637dc5a2c898a6, 0x113f9804bef90dae, 0x1b710b35131c471b,
        0x28db77f523047d84, 0x32caab7b40c72493, 0x3c9ebe0a15c9bebc, 0x431d67c49c100d4c,
        0x4cc5d4becb3e42b6, 0x597f299cfc657e2a, 0x5fcb6fab3ad6faec, 0x6c44198c4a475817,
    ];

    fn new() -> Self {
        Self {
            state: [
                0x6a09e667f3bcc908,
                0xbb67ae8584caa73b,
                0x3c6ef372fe94f82b,
                0xa54ff53a5f1d36f1,
                0x510e527fade682d1,
                0x9b05688c2b3e6c1f,
                0x1f83d9abfb41bd6b,
                0x5be0cd19137e2179,
            ],
            buf: [0; 128],
            buf_len: 0,
            total_bytes: 0,
        }
    }

    fn update(&mut self, mut data: &[u8]) {
        self.total_bytes = self.total_bytes.wrapping_add(data.len() as u128);
        if self.buf_len > 0 {
            let take = (128 - self.buf_len).min(data.len());
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 128 {
                let block = self.buf;
                self.compress(&block);
                self.buf_len = 0;
            }
        }
        while data.len() >= 128 {
            let mut block = [0u8; 128];
            block.copy_from_slice(&data[..128]);
            self.compress(&block);
            data = &data[128..];
        }
        if !data.is_empty() {
            self.buf[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    fn finalize(mut self) -> [u8; 64] {
        let total_bits = self.total_bytes.wrapping_mul(8);
        self.buf[self.buf_len] = 0x80;
        self.buf_len += 1;
        if self.buf_len > 112 {
            self.buf[self.buf_len..128].fill(0);
            let block = self.buf;
            self.compress(&block);
            self.buf_len = 0;
        }
        self.buf[self.buf_len..112].fill(0);
        self.buf[112..128].copy_from_slice(&total_bits.to_be_bytes());
        let block = self.buf;
        self.compress(&block);

        let mut out = [0u8; 64];
        for (i, word) in self.state.iter().enumerate() {
            out[i * 8..(i + 1) * 8].copy_from_slice(&word.to_be_bytes());
        }
        out
    }

    fn compress(&mut self, block: &[u8; 128]) {
        let mut w = [0u64; 80];
        for i in 0..16 {
            w[i] = u64::from_be_bytes([
                block[i * 8],
                block[i * 8 + 1],
                block[i * 8 + 2],
                block[i * 8 + 3],
                block[i * 8 + 4],
                block[i * 8 + 5],
                block[i * 8 + 6],
                block[i * 8 + 7],
            ]);
        }
        for i in 16..80 {
            let s0 = w[i - 15].rotate_right(1) ^ w[i - 15].rotate_right(8) ^ (w[i - 15] >> 7);
            let s1 = w[i - 2].rotate_right(19) ^ w[i - 2].rotate_right(61) ^ (w[i - 2] >> 6);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = self.state;
        for (&k, &wi) in Self::K.iter().zip(&w) {
            let s1 = e.rotate_right(14) ^ e.rotate_right(18) ^ e.rotate_right(41);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(k)
                .wrapping_add(wi);
            let s0 = a.rotate_right(28) ^ a.rotate_right(34) ^ a.rotate_right(39);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        self.state[0] = self.state[0].wrapping_add(a);
        self.state[1] = self.state[1].wrapping_add(b);
        self.state[2] = self.state[2].wrapping_add(c);
        self.state[3] = self.state[3].wrapping_add(d);
        self.state[4] = self.state[4].wrapping_add(e);
        self.state[5] = self.state[5].wrapping_add(f);
        self.state[6] = self.state[6].wrapping_add(g);
        self.state[7] = self.state[7].wrapping_add(h);
    }
}

// ------------------------------------------------------------------------------------------
// Field arithmetic modulo p = 2^255 - 19 (5 x 51-bit limbs)

const MASK51: u64 = (1u64 << 51) - 1;

#[derive(Clone, Copy, Debug)]
struct Fe([u64; 5]);

impl Fe {
    const ZERO: Fe = Fe([0, 0, 0, 0, 0]);
    const ONE: Fe = Fe([1, 0, 0, 0, 0]);

    /// Curve constant d = -121665 / 121666 mod p.
    const D: Fe = Fe([
        929955233495203,
        466365720129213,
        1662059464998953,
        2033849074728123,
        1442794654840575,
    ]);

    /// 2 * d mod p.
    const D2: Fe = Fe([
        1859910466990425,
        932731440258426,
        1072319116312658,
        1815898335770999,
        633789495995903,
    ]);

    /// sqrt(-1) = 2^((p - 1) / 4) mod p.
    const SQRT_M1: Fe = Fe([
        1718705420411056,
        234908883556509,
        2233514472574048,
        2117202627021982,
        765476049583133,
    ]);

    fn from_bytes_canonical(bytes: &[u8; 32]) -> Option<Fe> {
        // p = 2^255 - 19; reject top bit set or value >= p.
        if bytes[31] & 0x80 != 0 {
            return None;
        }
        let fe = Self::from_bytes_unchecked(bytes);
        if fe.to_bytes() != *bytes {
            return None;
        }
        Some(fe)
    }

    fn from_bytes_unchecked(bytes: &[u8; 32]) -> Fe {
        let load8 = |off: usize| -> u64 {
            u64::from_le_bytes([
                bytes[off],
                bytes[off + 1],
                bytes[off + 2],
                bytes[off + 3],
                bytes[off + 4],
                bytes[off + 5],
                bytes[off + 6],
                bytes[off + 7],
            ])
        };
        let l0 = load8(0) & MASK51;
        let l1 = (load8(6) >> 3) & MASK51;
        let l2 = (load8(12) >> 6) & MASK51;
        let l3 = (load8(19) >> 1) & MASK51;
        let l4 = (load8(24) >> 12) & MASK51;
        Fe([l0, l1, l2, l3, l4])
    }

    fn reduce(mut h: [u64; 5]) -> Fe {
        let mut c = h[0] >> 51;
        h[0] &= MASK51;
        h[1] += c;
        c = h[1] >> 51;
        h[1] &= MASK51;
        h[2] += c;
        c = h[2] >> 51;
        h[2] &= MASK51;
        h[3] += c;
        c = h[3] >> 51;
        h[3] &= MASK51;
        h[4] += c;
        c = h[4] >> 51;
        h[4] &= MASK51;
        h[0] += c * 19;
        c = h[0] >> 51;
        h[0] &= MASK51;
        h[1] += c;
        c = h[1] >> 51;
        h[1] &= MASK51;
        h[2] += c;
        Fe(h)
    }

    fn add(self, rhs: Fe) -> Fe {
        Self::reduce([
            self.0[0] + rhs.0[0],
            self.0[1] + rhs.0[1],
            self.0[2] + rhs.0[2],
            self.0[3] + rhs.0[3],
            self.0[4] + rhs.0[4],
        ])
    }

    fn sub(self, rhs: Fe) -> Fe {
        // Add 2*p to avoid underflow before reducing.
        const TWO_P: [u64; 5] = [
            0x000f_ffff_ffff_ffda,
            0x000f_ffff_ffff_fffe,
            0x000f_ffff_ffff_fffe,
            0x000f_ffff_ffff_fffe,
            0x000f_ffff_ffff_fffe,
        ];
        Self::reduce([
            (self.0[0] + TWO_P[0]) - rhs.0[0],
            (self.0[1] + TWO_P[1]) - rhs.0[1],
            (self.0[2] + TWO_P[2]) - rhs.0[2],
            (self.0[3] + TWO_P[3]) - rhs.0[3],
            (self.0[4] + TWO_P[4]) - rhs.0[4],
        ])
    }

    fn neg(self) -> Fe {
        Fe::ZERO.sub(self)
    }

    fn mul(self, rhs: Fe) -> Fe {
        let a = self.0.map(u128::from);
        let b = rhs.0.map(u128::from);
        let b1_19 = b[1] * 19;
        let b2_19 = b[2] * 19;
        let b3_19 = b[3] * 19;
        let b4_19 = b[4] * 19;

        let mut t0 = a[0] * b[0] + a[1] * b4_19 + a[2] * b3_19 + a[3] * b2_19 + a[4] * b1_19;
        let mut t1 = a[0] * b[1] + a[1] * b[0] + a[2] * b4_19 + a[3] * b3_19 + a[4] * b2_19;
        let mut t2 = a[0] * b[2] + a[1] * b[1] + a[2] * b[0] + a[3] * b4_19 + a[4] * b3_19;
        let mut t3 = a[0] * b[3] + a[1] * b[2] + a[2] * b[1] + a[3] * b[0] + a[4] * b4_19;
        let mut t4 = a[0] * b[4] + a[1] * b[3] + a[2] * b[2] + a[3] * b[1] + a[4] * b[0];

        let mask = u128::from(MASK51);
        t1 += t0 >> 51;
        let mut r0 = (t0 & mask) as u64;
        t2 += t1 >> 51;
        let mut r1 = (t1 & mask) as u64;
        t3 += t2 >> 51;
        let r2 = (t2 & mask) as u64;
        t4 += t3 >> 51;
        let r3 = (t3 & mask) as u64;
        let carry = t4 >> 51;
        let r4 = (t4 & mask) as u64;

        t0 = u128::from(r0) + carry * 19;
        r0 = (t0 & mask) as u64;
        r1 += (t0 >> 51) as u64;
        Self::reduce([r0, r1, r2, r3, r4])
    }

    fn sq(self) -> Fe {
        self.mul(self)
    }

    /// Computes `self^((p - 5) / 8) = self^(2^252 - 3) mod p`.
    fn pow_p58(self) -> Fe {
        // Binary exponentiation over the 252-bit exponent 2^252 - 3:
        // bits 251..=2 are 1, bit 1 is 0, bit 0 is 1.
        let mut result = Fe::ONE;
        let mut base = self;
        for bit in 0..252 {
            if bit != 1 {
                result = result.mul(base);
            }
            base = base.sq();
        }
        result
    }

    fn to_bytes(self) -> [u8; 32] {
        let mut h = Self::reduce(self.0).0;
        // Full canonical reduction modulo p = 2^255 - 19.
        let mut q = (h[0] + 19) >> 51;
        q = (h[1] + q) >> 51;
        q = (h[2] + q) >> 51;
        q = (h[3] + q) >> 51;
        q = (h[4] + q) >> 51;

        h[0] += 19 * q;
        let mut c = h[0] >> 51;
        h[0] &= MASK51;
        h[1] += c;
        c = h[1] >> 51;
        h[1] &= MASK51;
        h[2] += c;
        c = h[2] >> 51;
        h[2] &= MASK51;
        h[3] += c;
        c = h[3] >> 51;
        h[3] &= MASK51;
        h[4] += c;
        h[4] &= MASK51;

        let mut out = [0u8; 32];
        let w0 = h[0] | (h[1] << 51);
        let w1 = (h[1] >> 13) | (h[2] << 38);
        let w2 = (h[2] >> 26) | (h[3] << 25);
        let w3 = (h[3] >> 39) | (h[4] << 12);
        out[0..8].copy_from_slice(&w0.to_le_bytes());
        out[8..16].copy_from_slice(&w1.to_le_bytes());
        out[16..24].copy_from_slice(&w2.to_le_bytes());
        out[24..32].copy_from_slice(&w3.to_le_bytes());
        out
    }

    fn eq_mod_p(self, rhs: Fe) -> bool {
        self.to_bytes() == rhs.to_bytes()
    }
}

// ------------------------------------------------------------------------------------------
// Group order L = 2^252 + 27742317777372353535851937790883648493

/// Little-endian 32-byte encoding of L.
const L_BYTES: [u8; 32] = [
    0xed, 0xd3, 0xf5, 0x5c, 0x1a, 0x63, 0x12, 0x58,
    0xd6, 0x9c, 0xf7, 0xa2, 0xde, 0xf9, 0xde, 0x14,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10,
];

fn scalar_is_canonical(s: &[u8; 32]) -> bool {
    for i in (0..32).rev() {
        if s[i] < L_BYTES[i] {
            return true;
        }
        if s[i] > L_BYTES[i] {
            return false;
        }
    }
    false
}

/// Reduces a 64-byte little-endian integer modulo L, returning its 32-byte little-endian residue.
fn scalar_reduce_64(input: &[u8; 64]) -> [u8; 32] {
    // 5-limb 64-bit accumulator (only needs 253 bits + 1 carry bit, so 5 limbs never overflow).
    let l: [u64; 5] = [
        u64::from_le_bytes(L_BYTES[0..8].try_into().unwrap()),
        u64::from_le_bytes(L_BYTES[8..16].try_into().unwrap()),
        u64::from_le_bytes(L_BYTES[16..24].try_into().unwrap()),
        u64::from_le_bytes(L_BYTES[24..32].try_into().unwrap()),
        0,
    ];
    let mut acc = [0u64; 5];

    let ge_l = |v: &[u64; 5]| -> bool {
        for i in (0..5).rev() {
            if v[i] > l[i] {
                return true;
            }
            if v[i] < l[i] {
                return false;
            }
        }
        true
    };
    let sub_l = |v: &mut [u64; 5]| {
        let mut borrow = 0u64;
        for i in 0..5 {
            let (d1, b1) = v[i].overflowing_sub(l[i]);
            let (d2, b2) = d1.overflowing_sub(borrow);
            v[i] = d2;
            borrow = u64::from(b1 || b2);
        }
    };

    for byte in input.iter().rev() {
        for bit in (0..8).rev() {
            // acc = (acc << 1) | bit_val
            let mut carry = u64::from((*byte >> bit) & 1);
            for limb in &mut acc {
                let next_carry = *limb >> 63;
                *limb = (*limb << 1) | carry;
                carry = next_carry;
            }
            if ge_l(&acc) {
                sub_l(&mut acc);
            }
        }
    }

    let mut out = [0u8; 32];
    out[0..8].copy_from_slice(&acc[0].to_le_bytes());
    out[8..16].copy_from_slice(&acc[1].to_le_bytes());
    out[16..24].copy_from_slice(&acc[2].to_le_bytes());
    out[24..32].copy_from_slice(&acc[3].to_le_bytes());
    out
}

// ------------------------------------------------------------------------------------------
// Extended twisted Edwards coordinates (X:Y:Z:T) where x = X/Z, y = Y/Z, x*y = T/Z

#[derive(Clone, Copy)]
struct ExtendedPoint {
    x: Fe,
    y: Fe,
    z: Fe,
    t: Fe,
}

impl ExtendedPoint {
    const IDENTITY: ExtendedPoint = ExtendedPoint {
        x: Fe::ZERO,
        y: Fe::ONE,
        z: Fe::ONE,
        t: Fe::ZERO,
    };

    /// RFC 8032 §5.1 Ed25519 basepoint B (y = 4/5 mod p, x even).
    fn basepoint() -> ExtendedPoint {
        const BY: [u8; 32] = [
            0x58, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66,
            0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66,
            0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66,
            0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66,
        ];
        Self::from_bytes(&BY).expect("Ed25519 basepoint is always valid")
    }

    fn from_bytes(bytes: &[u8; 32]) -> Option<ExtendedPoint> {
        let sign = bytes[31] >> 7;
        let mut y_bytes = *bytes;
        y_bytes[31] &= 0x7f;
        let y = Fe::from_bytes_canonical(&y_bytes)?;

        let y2 = y.sq();
        let u = y2.sub(Fe::ONE);
        let v = Fe::D.mul(y2).add(Fe::ONE);

        // Candidate x = u * v^3 * (u * v^7)^((p - 5) / 8)
        let v2 = v.sq();
        let v3 = v2.mul(v);
        let v7 = v3.sq().mul(v);
        let uv3 = u.mul(v3);
        let mut x = uv3.mul(u.mul(v7).pow_p58());

        let vx2 = v.mul(x.sq());
        if !vx2.eq_mod_p(u) {
            if vx2.eq_mod_p(u.neg()) {
                x = x.mul(Fe::SQRT_M1);
            } else {
                return None;
            }
        }

        let x_bytes = x.to_bytes();
        // RFC 8032 §5.1.3: if x == 0 and sign == 1, decoding fails.
        if x_bytes == [0u8; 32] && sign == 1 {
            return None;
        }
        if (x_bytes[0] & 1) != sign {
            x = x.neg();
        }
        Some(ExtendedPoint {
            x,
            y,
            z: Fe::ONE,
            t: x.mul(y),
        })
    }

    /// Complete unified addition on twisted Edwards curve with a = -1 (RFC 8032 §5.1.4).
    fn add(&self, other: &ExtendedPoint) -> ExtendedPoint {
        let a = self.y.sub(self.x).mul(other.y.sub(other.x));
        let b = self.y.add(self.x).mul(other.y.add(other.x));
        let c = self.t.mul(Fe::D2).mul(other.t);
        let d = self.z.mul(other.z);
        let d = d.add(d);
        let e = b.sub(a);
        let f = d.sub(c);
        let g = d.add(c);
        let h = b.add(a);
        ExtendedPoint {
            x: e.mul(f),
            y: g.mul(h),
            t: e.mul(h),
            z: f.mul(g),
        }
    }

    fn double(&self) -> ExtendedPoint {
        self.add(self)
    }

    fn mul_by_cofactor(&self) -> ExtendedPoint {
        self.double().double().double()
    }

    fn scalar_mul(&self, scalar_le: &[u8; 32]) -> ExtendedPoint {
        let mut result = ExtendedPoint::IDENTITY;
        for byte in scalar_le.iter().rev() {
            for bit in (0..8).rev() {
                result = result.double();
                if (*byte >> bit) & 1 == 1 {
                    result = result.add(self);
                }
            }
        }
        result
    }

    fn equals(&self, other: &ExtendedPoint) -> bool {
        self.x.mul(other.z).eq_mod_p(other.x.mul(self.z))
            && self.y.mul(other.z).eq_mod_p(other.y.mul(self.z))
    }

    fn is_identity(&self) -> bool {
        self.equals(&ExtendedPoint::IDENTITY)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex_decode(s: &str) -> Vec<u8> {
        let clean: String = s.chars().filter(|c| !c.is_whitespace()).collect();
        assert_eq!(clean.len() % 2, 0);
        (0..clean.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&clean[i..i + 2], 16).unwrap())
            .collect()
    }

    fn to_32(s: &str) -> [u8; 32] {
        hex_decode(s).try_into().unwrap()
    }

    fn to_64(s: &str) -> [u8; 64] {
        hex_decode(s).try_into().unwrap()
    }

    #[test]
    fn basepoint_times_order_l_is_identity() {
        let b = ExtendedPoint::basepoint();
        assert!(!b.is_identity());
        assert!(b.scalar_mul(&L_BYTES).is_identity());
    }

    #[test]
    fn rfc8032_test_vector_1_empty_message() {
        let pk = to_32("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a");
        let sig = to_64(
            "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155\
             5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
        );
        assert!(verify(&pk, b"", &sig));
        assert!(!verify(&pk, b"a", &sig));
    }

    #[test]
    fn rfc8032_test_vector_2_one_byte() {
        let pk = to_32("3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c");
        let sig = to_64(
            "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da\
             085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00",
        );
        assert!(verify(&pk, &[0x72], &sig));
        assert!(!verify(&pk, &[0x73], &sig));
    }

    #[test]
    fn rfc8032_test_vector_3_two_bytes() {
        let pk = to_32("fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025");
        let sig = to_64(
            "6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac\
             18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a",
        );
        assert!(verify(&pk, &[0xaf, 0x82], &sig));
    }

    #[test]
    fn rfc8032_test_vector_sha_abc() {
        let pk = to_32("ec172b93ad5e563bf4932c70e1245034c35467ef2efd4d64ebf819683467e2bf");
        let msg = hex_decode(
            "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a\
             2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f",
        );
        let sig = to_64(
            "dc2a4459e7369633a52b1bf277839a00201009a3efbf3ecb69bea2186c26b589\
             09351fc9ac90b3ecfdfbc7c66431e0303dca179c138ac17ad9bef1177331a704",
        );
        assert!(verify(&pk, &msg, &sig));
    }

    #[test]
    fn rejects_malleable_s_and_small_order_keys() {
        let pk = to_32("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a");
        let mut sig = to_64(
            "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155\
             5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
        );
        // Flip bit in R -> must fail.
        sig[0] ^= 1;
        assert!(!verify(&pk, b"", &sig));
        sig[0] ^= 1;
        // Set S = L (non-canonical) -> must fail.
        sig[32..].copy_from_slice(&L_BYTES);
        assert!(!verify(&pk, b"", &sig));
        // Identity public key (0x01, 0, ..., 0) -> must fail.
        let mut id_pk = [0u8; 32];
        id_pk[0] = 1;
        assert!(!verify(&id_pk, b"", &sig));
    }

    #[test]
    fn base64_decode_handles_padding_and_rejects_garbage() {
        assert_eq!(base64_decode("SGVsbG8=").as_deref(), Some(b"Hello".as_slice()));
        assert_eq!(base64_decode("SGVsbG8").as_deref(), Some(b"Hello".as_slice()));
        assert_eq!(base64_decode("Zm8=").as_deref(), Some(b"fo".as_slice()));
        assert_eq!(base64_decode("Zg==").as_deref(), Some(b"f".as_slice()));
        assert_eq!(base64_decode("not!valid"), None);
        assert_eq!(base64_decode("A"), None);
    }
}
