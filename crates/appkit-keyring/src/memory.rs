//! The keyring in memory: the same contract as the system's, for the tests of the kit and of an app.

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, PoisonError};

use crate::{Error, Secret, SecretKey, SecretStore};

/// A keyring that lives as long as the value. [`MemoryStore::unavailable`] is one that refuses every call, for the
/// error paths of an app.
#[derive(Debug, Default)]
pub struct MemoryStore {
    entries: Mutex<HashMap<SecretKey, Secret>>,
    unavailable: bool,
}

impl MemoryStore {
    /// An empty keyring.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// A keyring that answers every call with [`Error::NoAccess`], as a locked keyring does.
    #[must_use]
    pub fn unavailable() -> Self {
        Self {
            entries: Mutex::default(),
            unavailable: true,
        }
    }

    /// How many secrets it holds.
    #[must_use]
    pub fn len(&self) -> usize {
        self.entries().len()
    }

    /// Whether it holds no secret.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries().is_empty()
    }

    fn entries(&self) -> MutexGuard<'_, HashMap<SecretKey, Secret>> {
        // A test that panicked while holding the lock leaves a map that is still whole.
        self.entries.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn reachable(&self) -> Result<(), Error> {
        if self.unavailable {
            Err(Error::NoAccess)
        } else {
            Ok(())
        }
    }
}

impl SecretStore for MemoryStore {
    fn set(&self, key: &SecretKey, secret: &Secret) -> Result<(), Error> {
        self.reachable()?;
        self.entries().insert(key.clone(), secret.clone());
        Ok(())
    }

    fn get(&self, key: &SecretKey) -> Result<Option<Secret>, Error> {
        self.reachable()?;
        Ok(self.entries().get(key).cloned())
    }

    fn delete(&self, key: &SecretKey) -> Result<bool, Error> {
        self.reachable()?;
        Ok(self.entries().remove(key).is_some())
    }
}
