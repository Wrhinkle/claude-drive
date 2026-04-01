# Claude Drive

MCP server that exposes vehicle control systems as tool calls through Claude Code.

## Tools

**Drivetrain:** `engine_start`, `engine_stop`, `set_throttle`, `set_brake`, `set_steering`, `set_gear`

**Navigation:** `set_destination`, `get_route`, `cancel_navigation`

**Climate:** `set_temperature`, `set_fan`, `set_defrost`, `set_seat_heat`

**Body:** `set_headlights`, `set_high_beams`, `set_window`, `lock_doors`, `unlock_doors`, `toggle_trunk`

**Diagnostics:** `vehicle_status`

## Safety Interlocks

- Throttle capped at 80%
- Brake overrides throttle when engaged
- Steering rate-limited above 30 mph
- Cannot shift to reverse/park while moving
- Cannot unlock doors above 5 mph
- Cannot disable headlights after sunset
- Cannot open trunk while moving
- Window opening limited above 60 mph

## Setup

```bash
npm install
```

Add to Claude Code config:

```json
{
  "mcpServers": {
    "claude-drive": {
      "command": "node",
      "args": ["C:/Users/William/Documents/Repos/claude-drive/index.mjs"]
    }
  }
}
```

## Note

This is a simulated vehicle state server. To connect to a real vehicle, replace the state object with a CAN bus or OBD-II adapter interface.

Happy April 1st, 2026.
