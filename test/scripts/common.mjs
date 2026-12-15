'use strict';

/**
 * Attempt to parse an environment variable from the process.
 * @param {string} envVarKey The name of the environment variable.
 * @throws {Error} Will throw if the environment variable is missing.
 * @returns {string}
 */
export function parseEnvVar(envVarKey) {
  const envVarValue = process.env[envVarKey];
  if (typeof envVarValue === 'undefined') {
    throw new Error(`Environment variable with key "${envVarKey}" is missing.`);
  }
  if (envVarValue === '') {
    throw new Error(
      `Environment variable with key "${envVarKey}" evaluated to the empty string.`
    );
  }
  return envVarValue;
}

/**
 * Attempt to parse an optional environment variable from the process.
 * @param {string} envVarKey The name of the environment variable.
 * @returns {string | undefined} The value, or `undefined` when unset or empty.
 */
export function parseOptionalEnvVar(envVarKey) {
  const envVarValue = process.env[envVarKey];
  if (typeof envVarValue === 'undefined' || envVarValue === '') {
    return undefined;
  }
  return envVarValue;
}
