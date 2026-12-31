/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'File-level circular dependencies are strictly forbidden across src/.',
      from: { path: '^src/' },
      to: { circular: true },
    },
    {
      name: 'no-physics-to-presentation',
      severity: 'error',
      comment: 'Pure physics modules must never import UI, audio, or camera modules.',
      from: { path: '^src/physics/' },
      to: { path: '^src/(ui|audio|cameras)/' },
    },
    {
      name: 'no-new-physics-to-three',
      severity: 'error',
      comment: 'Keep new physics modules free of Three.js; legacy files are grandfathered until migrated.',
      from: {
        path: '^src/physics/',
        pathNot: '^src/physics/(CollisionDetector|obstacleContact|squadronTraffic)\\.js$',
      },
      to: { path: '^three$' },
    },
    {
      name: 'no-new-core-to-ui',
      severity: 'error',
      comment: 'Core simulation modules must not introduce new dependencies on src/ui/.',
      from: {
        path: '^src/core/',
        pathNot: '^src/core/(PhysicsIntegrator|PresetSpawner|SimulatorAudioCoordinator|SimulatorInputCoordinator|createSimulatorKernel|simulatorFlightStart)\\.js$',
      },
      to: { path: '^src/ui/' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(^node_modules/|^dist/)' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default'],
    },
  },
};
