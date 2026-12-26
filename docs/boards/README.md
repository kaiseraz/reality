# Boards Reality designed

Renders of boards a Reality bot designed and KiCad 9 checked, kept from the board engine
Reality shipped until December 2026. Bots choose their own board program now; whatever it is, the
board is judged by `apps/server/src/lab/pcb-file.ts`.

- `bms-bq76920-iso.png`, `bms-bq76920-top.png`: a 4S Li-ion BMS around the TI BQ76920 (30 parts,
  25 nets), routed by Freerouting on 75 x 95 mm: every net routed, 0 KiCad design-rule errors.
