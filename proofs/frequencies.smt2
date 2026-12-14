; Induction step for an arbitrary item. Each new event appends one
; position in its item's bucket. Both counts start at zero.
(set-logic QF_ALIA)
(declare-const positions (Array Int Int))
(declare-const watched Int)
(declare-const item Int)
(declare-const count Int)
(assert (>= count 0))
(assert (= count (select positions item)))
(define-fun updated () (Array Int Int)
  (store positions watched (+ 1 (select positions watched))))
(define-fun next () Int (+ count (ite (= watched item) 1 0)))
(check-sat)
(push)
(assert (distinct next (select updated item)))
(check-sat)
(pop)
; A checked u32 conversion permits the final representable occurrence
; and rejects the next one. A different item's event cannot overflow it.
(assert (<= count 4294967295))
(check-sat)
(assert (distinct (> (select updated item) 4294967295)
                  (and (= count 4294967295) (= watched item))))
(check-sat)
