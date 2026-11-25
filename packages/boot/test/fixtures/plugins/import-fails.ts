// Spec fixture: a module whose evaluation throws, so the row has no fiber (cordis-node24 G4).
export {}
throw new Error('fixture import failed on purpose')
