// Shared calculation services and stored discovery reads have distinct responsibilities.
export { candidateMatches } from './discovery-calculation.service.js';
export { legacyDiscoverCandidates as discoverCandidates } from './discovery.service.js';
