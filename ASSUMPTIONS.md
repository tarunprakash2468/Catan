# Assumptions

This implementation uses the attached rulebook as the gameplay source of truth. The notes below document places where the booklet leaves room for interpretation or where this codebase currently uses an explicit implementation choice.

## Rules Interpretations

- Variable setup chooses one of the six coastal corners at random as the start point for the `A-B-C` number-disc spiral, records that in state, and then assigns number discs counterclockwise while skipping the desert.
- The first player is determined by highest roll with tied rerolls among tied players only.
- In 3-player rooms the orange seat is removed from the lobby and cannot be claimed.
- Victory Point development cards stay hidden and are only auto-revealed when a player wins.
- Supply-shortage production is implemented exactly as requested:
  - if a resource type cannot satisfy all entitled players, nobody receives that resource
  - if exactly one player is entitled, that player takes as many as remain

## Board / Preset Notes

- Ports are represented as metadata on coastal intersections and exposed to the engine as `2:1` resource ports or `3:1` generic ports.
- The sea-frame implementation uses six shuffled frame-piece groups that flatten into the nine playable port slots around the main island.
- The fixed tutorial preset is restricted to 4-player rooms.

## Current Known Limitations

- The fixed tutorial starter preset is implemented as a deterministic preset, but its exact starting settlement and road coordinates are a best-effort transcription rather than a hand-verified one-to-one coordinate trace from the booklet diagram.
- The sea-frame shuffle follows the rulebook requirement that frame pieces and ports vary, but the current frame-piece metadata is modeled as grouped port slots instead of literal illustrated frame geometry.
- Because those two items are modeled abstractly, gameplay is correct once the board is generated, but the tutorial preset and frame-piece arrangement may not be visually identical to the booklet.
