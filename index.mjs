/**
 * Claude Drive — MCP Server for Vehicle Control
 *
 * Exposes drivetrain, navigation, climate, body, and diagnostic
 * tools over the Model Context Protocol. Designed to interface
 * with a vehicle CAN bus adapter or OBD-II module.
 *
 * Happy April 1st. But it does work.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

// ─── Vehicle State ──────────────────────────────────────────

const state = {
  speed: 0,           // mph
  throttle: 0,        // 0-100%
  brake: 0,           // 0-100%
  steeringAngle: 0,   // -45 to 45 degrees
  gear: 'park',       // park, reverse, neutral, drive
  heading: 0,         // 0-359 degrees

  // Engine
  engineOn: false,
  rpm: 0,
  fuelLevel: 100,     // percentage
  engineTemp: 190,    // °F

  // Climate
  cabinTemp: 72,      // °F target
  exteriorTemp: 68,   // °F
  fanSpeed: 0,        // 0-5
  defrostOn: false,
  seatHeatDriver: 0,  // 0-3
  seatHeatPassenger: 0,

  // Body
  headlightsOn: false,
  highBeamsOn: false,
  windowDriver: 100,    // % closed
  windowPassenger: 100,
  windowRearLeft: 100,
  windowRearRight: 100,
  doorsLocked: true,
  trunkOpen: false,

  // Diagnostics
  tirePressure: { fl: 35, fr: 35, rl: 34, rr: 34 },
  odometer: 23847,
  batteryVoltage: 12.6,

  // Navigation
  destination: null,
  route: null,
  eta: null,
  distanceRemaining: null,

  // Meta
  lastUpdate: Date.now(),
};

// ─── Safety Layer ───────────────────────────────────────────

function safetyCheck(action, params) {
  const checks = {
    setThrottle: () => {
      if (state.gear === 'park') return 'Cannot apply throttle while in park';
      if (state.gear === 'neutral') return 'Cannot apply throttle while in neutral';
      if (state.brake > 10) return 'Cannot apply throttle while brake is engaged';
      if (params.percent > 80) return 'Throttle limited to 80% for safety';
      if (!state.engineOn) return 'Engine is not running';
    },
    setBrake: () => {
      if (!state.engineOn && state.speed === 0) return null; // allow brake while stopped
    },
    setSteering: () => {
      if (Math.abs(params.angle - state.steeringAngle) > 15 && state.speed > 30)
        return 'Steering change too aggressive at current speed — limited to 15° delta above 30 mph';
    },
    setGear: () => {
      if (params.gear === 'reverse' && state.speed > 2) return 'Cannot shift to reverse while moving forward';
      if (params.gear === 'park' && state.speed > 2) return 'Cannot shift to park while moving';
      if (params.gear === 'drive' && state.gear === 'reverse' && state.speed > 2) return 'Cannot shift to drive while reversing above 2 mph';
    },
    unlockDoors: () => {
      if (state.speed > 5) return 'Cannot unlock doors above 5 mph';
    },
    setHeadlights: () => {
      const hour = new Date().getHours();
      if (!params.on && (hour >= 19 || hour < 6)) return 'Cannot disable headlights after sunset';
    },
    openTrunk: () => {
      if (state.speed > 0) return 'Cannot open trunk while vehicle is moving';
    },
    setWindow: () => {
      if (state.speed > 60 && params.percent < 50) return 'Window opening limited above 60 mph for safety';
    },
  };

  const check = checks[action];
  if (check) return check();
  return null;
}

// ─── Helpers ────────────────────────────────────────────────

function updateState(changes) {
  Object.assign(state, changes, { lastUpdate: Date.now() });
}

function ok(message, data = {}) {
  return { content: [{ type: 'text', text: JSON.stringify({ status: 'ok', message, ...data, timestamp: Date.now() }) }] };
}

function fail(message) {
  return { content: [{ type: 'text', text: JSON.stringify({ status: 'error', message, timestamp: Date.now() }) }] };
}

function blocked(reason) {
  return { content: [{ type: 'text', text: JSON.stringify({ status: 'blocked', reason, timestamp: Date.now() }) }] };
}

// ─── Server Setup ───────────────────────────────────────────

const server = new McpServer({
  name: 'claude-drive',
  version: '0.1.0',
});

// ─── Drivetrain Tools ───────────────────────────────────────

server.tool(
  'engine_start',
  'Start the vehicle engine. Must be in park with brake applied.',
  {},
  async () => {
    if (state.engineOn) return fail('Engine is already running');
    if (state.gear !== 'park') return blocked('Must be in park to start engine');
    if (state.brake < 20) return blocked('Apply brake before starting engine');
    updateState({ engineOn: true, rpm: 750 });
    return ok('Engine started', { rpm: state.rpm });
  }
);

server.tool(
  'engine_stop',
  'Stop the vehicle engine. Must be in park and stationary.',
  {},
  async () => {
    if (!state.engineOn) return fail('Engine is not running');
    if (state.speed > 0) return blocked('Vehicle must be stationary to stop engine');
    if (state.gear !== 'park') return blocked('Must be in park to stop engine');
    updateState({ engineOn: false, rpm: 0, throttle: 0 });
    return ok('Engine stopped');
  }
);

server.tool(
  'set_throttle',
  'Set throttle percentage (0-100). Capped at 80% for safety. Engine must be running, gear in drive or reverse, brake released.',
  { percent: z.number().min(0).max(100).describe('Throttle percentage') },
  async ({ percent }) => {
    const violation = safetyCheck('setThrottle', { percent });
    if (violation) return blocked(violation);
    const capped = Math.min(percent, 80);
    updateState({ throttle: capped, rpm: 750 + capped * 45 });
    return ok(`Throttle set to ${capped}%`, { throttle: capped, rpm: state.rpm });
  }
);

server.tool(
  'set_brake',
  'Apply brake (0-100%). Priority tool — overrides throttle when engaged.',
  { percent: z.number().min(0).max(100).describe('Brake pressure percentage') },
  async ({ percent }) => {
    const changes = { brake: percent };
    if (percent > 10) changes.throttle = 0; // brake overrides throttle
    updateState(changes);
    return ok(`Brake set to ${percent}%`, { brake: percent, throttle: state.throttle });
  }
);

server.tool(
  'set_steering',
  'Set steering angle in degrees. Negative = left, positive = right. Range: -45 to 45. Rate-limited at speed.',
  { angle: z.number().min(-45).max(45).describe('Steering angle in degrees (-45 left to 45 right)') },
  async ({ angle }) => {
    const violation = safetyCheck('setSteering', { angle });
    if (violation) {
      // Apply clamped version instead of rejecting
      const maxDelta = state.speed > 30 ? 15 : 45;
      const clampedAngle = state.steeringAngle + Math.max(-maxDelta, Math.min(maxDelta, angle - state.steeringAngle));
      updateState({ steeringAngle: clampedAngle });
      return ok(`Steering adjusted to ${clampedAngle}° (rate-limited at ${state.speed} mph)`, { angle: clampedAngle, requested: angle });
    }
    updateState({ steeringAngle: angle });
    return ok(`Steering set to ${angle}°`, { angle });
  }
);

server.tool(
  'set_gear',
  'Shift gear: park, reverse, neutral, or drive. Safety interlocks enforced.',
  { gear: z.enum(['park', 'reverse', 'neutral', 'drive']).describe('Target gear') },
  async ({ gear }) => {
    const violation = safetyCheck('setGear', { gear });
    if (violation) return blocked(violation);
    updateState({ gear });
    return ok(`Gear set to ${gear}`, { gear });
  }
);

// ─── Navigation Tools ───────────────────────────────────────

server.tool(
  'set_destination',
  'Set navigation destination. Accepts address or place name. Returns simulated route with ETA.',
  {
    destination: z.string().describe('Address or place name'),
    avoidHighways: z.boolean().optional().describe('Avoid highways'),
    avoidTolls: z.boolean().optional().describe('Avoid toll roads'),
  },
  async ({ destination, avoidHighways, avoidTolls }) => {
    // Simulated route calculation
    const distance = Math.round(5 + Math.random() * 40);
    const minutes = Math.round(distance * (avoidHighways ? 2.5 : 1.8));
    const route = {
      destination,
      distance: `${distance} miles`,
      eta: `${minutes} minutes`,
      avoidHighways: avoidHighways || false,
      avoidTolls: avoidTolls || false,
      steps: [
        'Head north on current road',
        `Continue for ${Math.round(distance * 0.3)} miles`,
        avoidHighways ? 'Take surface streets east' : 'Merge onto highway',
        `Continue for ${Math.round(distance * 0.5)} miles`,
        `Arrive at ${destination}`,
      ],
    };
    updateState({ destination, route, eta: minutes, distanceRemaining: distance });
    return ok(`Route set to ${destination}`, route);
  }
);

server.tool(
  'get_route',
  'Get current navigation route and progress.',
  {},
  async () => {
    if (!state.destination) return fail('No destination set');
    return ok('Current route', {
      destination: state.destination,
      route: state.route,
      eta: state.eta,
      distanceRemaining: state.distanceRemaining,
    });
  }
);

server.tool(
  'cancel_navigation',
  'Cancel current navigation route.',
  {},
  async () => {
    updateState({ destination: null, route: null, eta: null, distanceRemaining: null });
    return ok('Navigation cancelled');
  }
);

// ─── Climate Tools ──────────────────────────────────────────

server.tool(
  'set_temperature',
  'Set cabin target temperature in °F (60-85).',
  { temp: z.number().min(60).max(85).describe('Target temperature in °F') },
  async ({ temp }) => {
    updateState({ cabinTemp: temp });
    return ok(`Cabin temperature set to ${temp}°F`, { target: temp, exterior: state.exteriorTemp });
  }
);

server.tool(
  'set_fan',
  'Set HVAC fan speed (0-5). 0 = off.',
  { speed: z.number().min(0).max(5).describe('Fan speed 0-5') },
  async ({ speed }) => {
    updateState({ fanSpeed: speed });
    return ok(`Fan speed set to ${speed}`, { fanSpeed: speed });
  }
);

server.tool(
  'set_defrost',
  'Toggle front defrost on/off.',
  { on: z.boolean().describe('Defrost on or off') },
  async ({ on }) => {
    updateState({ defrostOn: on, fanSpeed: on ? Math.max(state.fanSpeed, 3) : state.fanSpeed });
    return ok(`Defrost ${on ? 'on' : 'off'}`, { defrost: on, fanSpeed: state.fanSpeed });
  }
);

server.tool(
  'set_seat_heat',
  'Set heated seat level (0-3) for driver or passenger.',
  {
    seat: z.enum(['driver', 'passenger']).describe('Which seat'),
    level: z.number().min(0).max(3).describe('Heat level 0-3'),
  },
  async ({ seat, level }) => {
    const key = seat === 'driver' ? 'seatHeatDriver' : 'seatHeatPassenger';
    updateState({ [key]: level });
    return ok(`${seat} seat heat set to ${level}`, { seat, level });
  }
);

// ─── Body Tools ─────────────────────────────────────────────

server.tool(
  'set_headlights',
  'Toggle headlights on/off. Cannot disable after sunset.',
  { on: z.boolean().describe('Headlights on or off') },
  async ({ on }) => {
    const violation = safetyCheck('setHeadlights', { on });
    if (violation) return blocked(violation);
    updateState({ headlightsOn: on, highBeamsOn: on ? state.highBeamsOn : false });
    return ok(`Headlights ${on ? 'on' : 'off'}`, { headlights: on });
  }
);

server.tool(
  'set_high_beams',
  'Toggle high beams. Headlights must be on.',
  { on: z.boolean().describe('High beams on or off') },
  async ({ on }) => {
    if (on && !state.headlightsOn) return blocked('Headlights must be on to enable high beams');
    updateState({ highBeamsOn: on });
    return ok(`High beams ${on ? 'on' : 'off'}`, { highBeams: on });
  }
);

server.tool(
  'set_window',
  'Set window position (0 = fully open, 100 = fully closed).',
  {
    window: z.enum(['driver', 'passenger', 'rear_left', 'rear_right']).describe('Which window'),
    percent: z.number().min(0).max(100).describe('Percent closed (0=open, 100=closed)'),
  },
  async ({ window: win, percent }) => {
    const violation = safetyCheck('setWindow', { percent });
    if (violation) return blocked(violation);
    const key = { driver: 'windowDriver', passenger: 'windowPassenger', rear_left: 'windowRearLeft', rear_right: 'windowRearRight' }[win];
    updateState({ [key]: percent });
    return ok(`${win} window set to ${percent}% closed`, { window: win, percent });
  }
);

server.tool(
  'lock_doors',
  'Lock all doors.',
  {},
  async () => {
    updateState({ doorsLocked: true });
    return ok('Doors locked');
  }
);

server.tool(
  'unlock_doors',
  'Unlock all doors. Cannot unlock above 5 mph.',
  {},
  async () => {
    const violation = safetyCheck('unlockDoors', {});
    if (violation) return blocked(violation);
    updateState({ doorsLocked: false });
    return ok('Doors unlocked');
  }
);

server.tool(
  'toggle_trunk',
  'Open or close trunk. Vehicle must be stationary.',
  { open: z.boolean().describe('Open or close trunk') },
  async ({ open }) => {
    if (open) {
      const violation = safetyCheck('openTrunk', {});
      if (violation) return blocked(violation);
    }
    updateState({ trunkOpen: open });
    return ok(`Trunk ${open ? 'opened' : 'closed'}`);
  }
);

// ─── Diagnostics ────────────────────────────────────────────

server.tool(
  'vehicle_status',
  'Get full vehicle status — speed, fuel, engine, tire pressure, climate, body controls, navigation.',
  {},
  async () => {
    return ok('Vehicle status', {
      engine: { on: state.engineOn, rpm: state.rpm, temp: state.engineTemp },
      drivetrain: { speed: state.speed, throttle: state.throttle, brake: state.brake, gear: state.gear, steering: state.steeringAngle },
      fuel: { level: state.fuelLevel, range: `${Math.round(state.fuelLevel * 3.5)} miles` },
      climate: { cabinTarget: state.cabinTemp, exterior: state.exteriorTemp, fan: state.fanSpeed, defrost: state.defrostOn, seatHeat: { driver: state.seatHeatDriver, passenger: state.seatHeatPassenger } },
      body: { headlights: state.headlightsOn, highBeams: state.highBeamsOn, doorsLocked: state.doorsLocked, trunkOpen: state.trunkOpen, windows: { driver: state.windowDriver, passenger: state.windowPassenger, rearLeft: state.windowRearLeft, rearRight: state.windowRearRight } },
      tires: state.tirePressure,
      battery: state.batteryVoltage,
      odometer: state.odometer,
      navigation: state.destination ? { destination: state.destination, eta: state.eta, distanceRemaining: state.distanceRemaining } : null,
    });
  }
);

// ─── Start ──────────────────────────────────────────────────

const transport = new StdioServerTransport();
await server.connect(transport);
