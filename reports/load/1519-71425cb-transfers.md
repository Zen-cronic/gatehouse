# Transfer races on the integrated build, commit 71425cb

Stress round 3 (Addendum B). The transfers owner's script `load/scenarios/transfers-races.mjs`, unchanged except that `load/transfers-env.mjs` now also accepts the probe's port 8186. 5 rounds each, on the fresh short-hold stack of 1518-71425cb.md (ORDER_HOLD_SECONDS=3), right after the promo races. Machine load average at the start: 10.06 14.03 15.35.

| Scenario | Result | Bad rounds |
|---|---|---|
| T1 | pass | 0 of 5 |
| T2 | pass | 0 of 5 |
| T3 | pass | 0 of 5 |
| T4 | pass | 0 of 5 |
| T5 | pass | 0 of 5 |
| T6 | pass | 0 of 5 |

Incidents recorded by the script: []

Per round, last line of each scenario:

```
T1 round 5/5: ok {"tickets":4,"transfer_won":4,"checkin_won":0,"no_single_winner":0,"transfers_200":6}
T2 round 5/5: ok {"tickets":4,"refund_first":1,"transfer_then_refund":3,"bad_outcome":0,"transfers_200":3,"refund_entries":4}
T3 round 5/5: ok {"transfers_200":1,"won_200":1,"lost_404":1,"other":0}
T4 round 5/5: ok {"transfers_200":1,"won_200":1,"lost_404":9,"other":0}
T5 round 5/5: ok {"tickets":6,"cancel_after_ms":47,"cancel_ms":55,"transfers_200":18,"transfers_refused":0,"full_chains":6,"late_200":0,"void_tickets":6}
T6 round 5/5: ok {"transfers_200":3,"won_200":1,"lost_404":9,"other":0}
```
