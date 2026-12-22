#!/usr/bin/env bash
# Gera uma cópia da função de servidor que roda no Node (troca só a importação do Supabase e o Deno.serve) e executa os testes.
set -euo pipefail
cd "$(dirname "$0")"; mkdir -p .gerado
F=../supabase/functions/pre-marcacao-klingo
cp "$F/api.ts" .gerado/api.ts
sed -e 's#^import { createClient } from "jsr:@supabase/supabase-js@2";#const createClient = (..._a: unknown[]): any => ({});#' "$F/index.ts" > .gerado/idx_test.ts
sed -i 's/^Deno.serve(/(globalThis as any).Deno = (globalThis as any).Deno ?? { serve: () => {}, env: { get: () => undefined } };\n(globalThis as any).Deno.serve(/' .gerado/idx_test.ts
echo 'export { checarMedico, marcarOuRemarcar, cancelarPaciente, conferirPaciente, cancelarEquipe, agendarEquipe, salvarDados, quandoMs, KlingoErro };' >> .gerado/idx_test.ts
echo 'export { detalheDoErro } from "./api.ts";' >> .gerado/idx_test.ts
node --experimental-strip-types pre-marcacao-klingo.test.mjs 2>&1 | grep -v ExperimentalWarning
