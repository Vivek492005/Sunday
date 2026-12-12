// @sunday/gateway — provider adapters, registry, router (§10).
// API-first: OpenRouter + Groq over OpenAI-compatible streaming endpoints.
// Keys come from the environment, never from the repo.
export * from './types.js';
export * from './openai-compatible.js';
export * from './providers.js';
export * from './registry.js';
export * from './router.js';
export * from './policies.js';
export * from './models.js';
export * from './catalog.js';
export * from './auto-route.js';
export * from './local-chat.js';
export * from './routing-log.js';
export * from './scheduler.js';
export * from './multi-scheduler.js';
export * from './testing.js';
