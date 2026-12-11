import { randomBytes } from 'node:crypto'
import {
  ABSOLEM_CONTROL_PIPE_PREFIX,
  HUB_CONTROL_ENV_KEYS,
  HUB_CONTROL_PIPE_PREFIX,
  HUB_CONTROL_SESSION_SUFFIX_BYTES,
  HUB_CONTROL_TOKEN_BYTES
} from '../../shared/hubControl'

/**
 * Segredos de uma sessão de controle Hub <-> Absolem.
 *
 * O sufixo dos dois pipes e os dois tokens nascem juntos e vivem só na memória
 * do main do Hub. Nada aqui é persistido: o token chega ao Absolem apenas pelo
 * `env` do processo filho (ver `controlEnvRecord`).
 */
export interface ControlSessionSecrets {
  suffix: string
  hubPipe: string
  hubToken: string
  absolemPipe: string
  absolemToken: string
}

export type RandomBytes = (size: number) => Buffer

export function createControlSessionSecrets(
  generate: RandomBytes = randomBytes
): ControlSessionSecrets {
  const suffix = generate(HUB_CONTROL_SESSION_SUFFIX_BYTES).toString('hex')
  return {
    suffix,
    hubPipe: `${HUB_CONTROL_PIPE_PREFIX}${suffix}`,
    hubToken: generate(HUB_CONTROL_TOKEN_BYTES).toString('hex'),
    absolemPipe: `${ABSOLEM_CONTROL_PIPE_PREFIX}${suffix}`,
    absolemToken: generate(HUB_CONTROL_TOKEN_BYTES).toString('hex')
  }
}

/** Rotaciona apenas os tokens, preservando o nome dos pipes da sessão. */
export function rotateControlTokens(
  current: ControlSessionSecrets,
  generate: RandomBytes = randomBytes
): ControlSessionSecrets {
  return {
    ...current,
    hubToken: generate(HUB_CONTROL_TOKEN_BYTES).toString('hex'),
    absolemToken: generate(HUB_CONTROL_TOKEN_BYTES).toString('hex')
  }
}

/** Formato exato esperado pelo `env` do filho Absolem. */
export function controlEnvRecord(secrets: ControlSessionSecrets): Record<string, string> {
  return {
    [HUB_CONTROL_ENV_KEYS.hubPipe]: secrets.hubPipe,
    [HUB_CONTROL_ENV_KEYS.hubToken]: secrets.hubToken,
    [HUB_CONTROL_ENV_KEYS.absolemPipe]: secrets.absolemPipe,
    [HUB_CONTROL_ENV_KEYS.absolemToken]: secrets.absolemToken
  }
}
