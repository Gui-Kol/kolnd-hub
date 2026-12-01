import { defineConfig } from 'vitest/config'

// Testes unitários co-localizados, sempre em ambiente Node (sem Electron real).
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'tests/**/*.test.ts'],
    exclude: ['node_modules', 'out', 'dist', 'resources', 'tests/e2e/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'lcov'],
      reportsDirectory: './coverage',
      // Só lógica de main/shared entra na meta. Renderer, preload, scripts e
      // composições que só ligam Electron ficam fora: a UI visual tem e2e/axe,
      // não meta de linha.
      include: ['src/main/**/*.ts', 'src/shared/**/*.ts'],
      exclude: [
        '**/*.test.ts',
        '**/*.test.tsx',
        '**/*.d.ts',
        'out/**',
        'dist/**',
        'resources/**',
        'tests/**',
        '*.config.*',
        // Composição/eletron: sem unidade possível em Node puro.
        'src/main/index.ts',
        'src/main/testUserData.ts',
        'src/main/**/instance.ts',
        'src/main/gemini/sdk.ts',
        'src/main/gemini/transport.ts',
        'src/main/ipc/index.ts',
        'src/main/actions/shortcut.ts',
        'src/main/voice/shortcut.ts',
        // Harness visual (task 23): só roda com ABSOLEM_VISUAL_DIR e app não
        // empacotado; captura screenshot, não é caminho de produção.
        'src/main/visual/**',
        // Smoke/harness de DEV: import dinâmico sob `import.meta.env.DEV`.
        'src/main/dev/**'
      ],
      // Medição após a série de testes de IPC (medição local: statements 87,8 /
      // branches 78,0 / functions 90,5 / lines 87,8; `main/ipc` 94,8 já sem o
      // harness visual/smoke). Meta com folga, sem ficar acima do medido.
      thresholds: {
        lines: 80,
        branches: 70,
        functions: 85,
        statements: 80
      }
    }
  }
})
