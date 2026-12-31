# Airtower

Design to cut for the Makera Carvera Air. Import a design, get bits and steps chosen with reasons, simulate the exact G-code, then run it. An assistant can do all of it over MCP except start a cut.

**It has not cut anything real yet.** It has run whole jobs against the community firmware compiled to run on a computer, but never against a physical machine or Makera's own firmware. Do the first cuts in scrap foam or softwood, with a hand on the emergency stop.

## Install

**Mac (Apple silicon).** Unzip, drag Airtower to Applications and open it. It has no paid Apple certificate, so macOS blocks it the first time: open System Settings, Privacy & Security, and choose Open Anyway. Say yes when it asks to use the local network, or it cannot reach the machine.

**Windows.** Unzip the folder and run Airtower.exe. If SmartScreen appears, choose More info, then Run anyway. Allow it through the firewall on private networks so that it can find the machine.

**From source.** Node 22 or later: `npm install`, then `npm run app` for the window, or `npm start` for a browser address. `npm test` runs the checks. `npm run dist:mac` and `npm run dist:win` package it.

## Files

| Kind | Types | Notes |
| --- | --- | --- |
| Artwork | SVG, DXF | From AutoCAD, save as DXF. DWG is a closed format. |
| Models | STEP, IGES, STL, OBJ, 3MF | From AutoCAD, export STEP or IGES, or STL. From Blender, export STL or 3MF. |
| Finished jobs | NC, GCODE and similar | Checked and simulated before they run. |

Fonts: six are included, and it also uses the ones on your computer.

## First cut

1. **Design**: open a file, or type text.
2. **Stock**: enter the measured size and the material.
3. **Bits and steps**: read why each bit was chosen, compare others, and tick the ones you own under My bits.
4. **Simulate**: play the cut. Errors block the job.
5. **Run**: close the Makera controller, connect over WiFi, home, load the first bit, set the zero at the front left corner on the top face, then go through the checklist.

"Use the practice machine" on the Run tab goes through the same steps with nothing moving.

## Assistant (MCP)

Keep Airtower open and press **Connect an assistant** for the exact settings on your computer. The address is `http://127.0.0.1:4319/mcp`.

An assistant can import, place, plan, simulate, look at the result, pause, and stop. It cannot start a cut. Homing, moving, zeroing, bit changes and resuming stay off until you tick the box on the Run tab, and that resets each time the app opens. These limits guard against mistakes. They are not a wall against another program on your computer that is trying to get round them.

## Known gaps

- Not tried on a real Carvera Air yet. Connecting, homing, moving, bit changes, zeroing, sending, pausing, resuming and stopping were checked against community firmware 2.1.0 in [carvera_firmware_simulator](https://github.com/f355/carvera_firmware_simulator). Makera's own firmware was only checked by reading its source, and the older text connection only against the built-in practice machine. `tests/firmware.manual.ts` is that check.
- The simulation does not know about clamps, the spindle nose, the machine frame or a wrong zero.
- During a pause the spindle can keep turning.
- WiFi only, no USB. No probing or surface levelling, no fourth axis, no laser, no circuit boards.
- Models are cut from one side. Undercuts are left filled.
- Speeds come from Makera's published presets where they exist, and are cautious guesses elsewhere. Both are slow on large 3D parts.
- G-code from another program keeps its own bit numbers. The machine skips a bit change when the number matches the one it last measured.

## Layout

`src/core` importers, toolpaths, G-code and simulation. `src/machine` protocol, connection and simulated machine. `src/server` app state, actions, MCP and local web server. `src/ui` the window. `electron` the desktop shell. Third-party licences are in THIRD_PARTY.txt.
