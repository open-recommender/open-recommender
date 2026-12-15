; Offline ties compare the first four bytes as an unsigned big-endian word.
; Equal prefixes must fall back to the full SHA-256 digest.
(set-logic QF_BV)
(declare-const a (_ BitVec 256))
(declare-const b (_ BitVec 256))
(define-fun prefix ((x (_ BitVec 256))) (_ BitVec 32) ((_ extract 255 224) x))
(define-fun before () Bool
  (ite (= (prefix a) (prefix b)) (bvult a b) (bvult (prefix a) (prefix b))))
(push)
(assert (and (= (prefix a) (prefix b)) (distinct a b) before))
(check-sat)
(pop)
(assert (distinct before (bvult a b)))
(check-sat)
