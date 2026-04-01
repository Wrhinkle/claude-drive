# Claude Drive

An MCP server that gives Claude full control of your vehicle.

Claude Drive exposes your car's drivetrain, navigation, climate, body controls, and diagnostics as tool calls through the [Model Context Protocol](https://modelcontextprotocol.io). Connect it to Claude Code and your commute becomes part of your workflow.

Tell Claude where you need to be. It handles the rest.

## Architecture

```
┌──────────────────────────────┐
│         CLAUDE CODE          │
│   Natural language → intent  │
└──────────────┬───────────────┘
               │ MCP (stdio)
┌──────────────┴───────────────┐
│     CLAUDE DRIVE SERVER      │
│  Tool routing + state mgmt   │
├──────────────────────────────┤
│     SAFETY INTERLOCK LAYER   │
│  12 real-time constraints    │
└──┬──────┬──────┬──────┬──┬───┘
   │      │      │      │  │
┌──┴──┐┌──┴──┐┌──┴──┐┌──┴──┐┌──┴──┐
│DRIVE││ NAV ││CLIM ││BODY ││DIAG │
│TRAIN││     ││ATE  ││     ││     │
└──┬──┘└──┬──┘└──┬──┘└──┬──┘└──┬──┘
   │      │      │      │      │
┌──┴──────┴──────┴──────┴──────┴───┐
│    OBD-II / CAN BUS ADAPTER     │
│    ECU · TCU · BCM · HVAC · IC  │
└──────────────────────────────────┘
```

The server sits between Claude Code and a vehicle interface layer. In production, the bottom layer connects to the OBD-II diagnostic port or directly to the CAN bus through a hardware adapter. Every vehicle function is exposed as a typed MCP tool with input validation, safety bounds, and real-time state tracking.

Claude doesn't need to understand the vehicle's electrical architecture. It understands intent — "drive to the office," "it's cold in here," "park." The server translates that into safe, validated control signals.

## 22 Tools Across 5 Subsystems

### Drivetrain
| Tool | Description |
|------|-------------|
| `engine_start` | Start engine. Must be in park with brake applied. |
| `engine_stop` | Stop engine. Must be stationary and in park. |
| `set_throttle` | Set throttle 0-100%. Capped at 80% for safety. |
| `set_brake` | Apply brake 0-100%. Priority tool — overrides throttle. |
| `set_steering` | Steering angle -45 to 45 degrees. Rate-limited at speed. |
| `set_gear` | Shift: park, reverse, neutral, drive. Interlocked. |

### Navigation
| Tool | Description |
|------|-------------|
| `set_destination` | Set destination by address or place name. Supports highway/toll avoidance. |
| `get_route` | Get current route, ETA, and remaining distance. |
| `cancel_navigation` | Cancel active navigation. |

### Climate
| Tool | Description |
|------|-------------|
| `set_temperature` | Cabin target temperature (60-85 F). |
| `set_fan` | Fan speed 0-5. |
| `set_defrost` | Toggle front defrost. Auto-raises fan to 3. |
| `set_seat_heat` | Heated seats 0-3 for driver or passenger. |

### Body
| Tool | Description |
|------|-------------|
| `set_headlights` | Toggle headlights. Cannot disable after sunset. |
| `set_high_beams` | Toggle high beams. Requires headlights on. |
| `set_window` | Window position 0-100%. Limited above 60 mph. |
| `lock_doors` | Lock all doors. |
| `unlock_doors` | Unlock all doors. Blocked above 5 mph. |
| `toggle_trunk` | Open/close trunk. Vehicle must be stationary. |

### Diagnostics
| Tool | Description |
|------|-------------|
| `vehicle_status` | Full vehicle state — speed, RPM, fuel, tire pressure, battery, engine temp, climate, body, navigation. |

## Safety Layer

Every control tool passes through a safety validation layer before executing. The server maintains a real-time vehicle state object that enforces physical constraints the language model has no reason to understand.

- **Throttle capped at 80%** — configurable per deployment
- **Brake overrides throttle** — any brake input above 10% zeros out throttle
- **Steering rate-limited at speed** — max 15 degree delta above 30 mph
- **Gear interlocks** — cannot shift to reverse or park while moving
- **Door locks enforced above 5 mph** — unlock requests rejected
- **Headlights locked on after sunset** — cannot disable between 7 PM and 6 AM
- **Trunk blocked while moving** — open requests rejected above 0 mph
- **Windows limited above 60 mph** — max 50% open at highway speed
- **Engine start requires park + brake** — no accidental starts
- **Reverse-to-drive blocked above 2 mph** — transmission protection
- **Park blocked above 2 mph** — transmission protection
- **Throttle blocked with brake engaged** — no simultaneous inputs

The model doesn't need to understand physics. It needs to understand intent. The safety layer handles the rest.

## Getting Started

```bash
npm install
```

Add to your Claude Code MCP config (`~/.claude.json` or project settings):

```json
{
  "mcpServers": {
    "claude-drive": {
      "command": "node",
      "args": ["/path/to/claude-drive/index.mjs"]
    }
  }
}
```

Then in Claude Code:

```
> Start the car and set the temperature to 70

✓ set_brake(50%)
✓ engine_start()
✓ set_temperature(70°F)
✓ set_fan(3)
Engine running. Cabin set to 70°F.

> Take me to the office, avoid the highway

✓ set_destination("office", avoidHighways: true)
Route set: 12 miles, ~28 minutes via surface streets.

> It's getting dark

✓ set_headlights(on)
Headlights on.
```

## Vehicle Interface

The current implementation runs against a simulated vehicle state object — every tool reads from and writes to an in-memory state machine. To connect to a real vehicle:

1. Replace the `state` object with reads from an OBD-II adapter (e.g., ELM327 over serial/Bluetooth)
2. Replace `updateState()` calls with CAN bus write commands
3. The safety layer, tool definitions, and MCP transport remain unchanged

Compatible adapters:
- **ELM327** — USB/Bluetooth/WiFi OBD-II, widely available
- **Macchina A0/P1** — open-source CAN bus interface
- **Comma.ai Panda** — OBD-II with CAN passthrough

The server is protocol-agnostic above the vehicle interface layer. Swap the adapter, keep the tools.

## Why

Most of the developer workday is already managed through AI tooling — code generation, orchestration, deployment, data access. The commute is dead time. Claude Drive is an experiment in closing that gap: what if the same agent that manages your infrastructure also manages your vehicle?

The MCP protocol already standardizes how AI models interact with external systems. Vehicles are just another external system with an API — throttle, brake, steering, climate, navigation. The protocol fits.

The safety architecture is the interesting part. Language models are excellent at interpreting intent and terrible at understanding physical constraints. The interlock layer is designed around that asymmetry: let the model do what it's good at (reasoning about what the user wants) and enforce what it can't know (physics, regulations, mechanical limits) at the system level.

## License

MIT
