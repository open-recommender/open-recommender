; For any eligible item with no evidence, its predecessors in the global
; score/tie ordering partition into untouched and touched eligible items.
; Truncating the untouched stream at k must not discard a global top-k item.
(set-logic QF_LIA)
(declare-const k Int)
(declare-const untouchedBefore Int)
(declare-const touchedBefore Int)
(assert (and (<= 1 k) (<= k 50) (>= untouchedBefore 0) (>= touchedBefore 0)))
(push)
(assert (>= untouchedBefore k))
(check-sat)
(assert (< (+ untouchedBefore touchedBefore) k))
(check-sat)
(pop)
; V1 row bound, assuming a validated ID length and the checked remaining
; capacity. The next offset must fit within the cap, including the digest.
(declare-const used Int)
(declare-const idBytes Int)
(declare-const edges Int)
(define-fun cap () Int 536870912)
(define-fun header () Int (+ 9 idBytes))
(assert (and (<= 42 used) (<= used cap) (<= 1 idBytes) (<= idBytes 128)))
(assert (and (>= edges 0) (<= edges (div (- cap used header) 8))))
(check-sat)
(assert (> (+ used header (* edges 8)) cap))
(check-sat)
