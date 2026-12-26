//! The open pairing requests of the hub: asked for by a phone without a code, decided at the PC. Held in memory
//! only; a restart, the end of the lifetime and a denial leave nothing of the offer.
//!
//! The person at the PC approves by typing the six digits the phone shows; the hub does not show them before. The
//! device is added when the phone fetches the approval, so that one that never comes back leaves no device behind.
//! The phone, for its part, keeps the pairing only once the person there has said that their PC accepted the number:
//! a hub put in between cannot make the own PC accept it.
//!
//! Who may call what (the tailnet for the phone, this machine for the decision) is the business of the routes; here
//! are the limits.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use appkit_core::authn::{Clock, RandomError, Secret};
use appkit_core::pair_compare::{self, Offer};

use crate::devices::clean_name;

/// The most requests that wait at once.
pub const MAX_OPEN: usize = 3;
/// How long a request may wait for a decision.
pub const LIFETIME: Duration = Duration::from_secs(300);
/// How long a commitment may wait for the values behind it.
pub const REVEAL_TIME: Duration = Duration::from_secs(30);
/// The least time between two status questions of one request.
pub const STATUS_EVERY: Duration = Duration::from_secs(2);
/// New requests of one sender per [`ASK_WINDOW`]; all senders the way does not name share one count.
const ASKS: usize = 5;
/// New requests of everyone per [`ASK_WINDOW`].
const ALL_ASKS: usize = 15;
const ASK_WINDOW: Duration = Duration::from_secs(60);
/// This many denials of one sender's requests within [`DENIAL_WINDOW`] end its new requests for [`PAUSE`].
const DENIALS: usize = 3;
const DENIAL_WINDOW: Duration = Duration::from_secs(600);
/// How long new requests are refused after too many denials; [`PairRequests::lift_pause`] ends it at the PC.
pub const PAUSE: Duration = Duration::from_secs(600);
/// Wrong numbers typed at the PC before the request is closed.
const TRIES: u8 = 3;
/// Decided requests kept so that the phone learns the answer.
const MAX_DECIDED: usize = 16;
/// Bytes of a request id and of the random value of the hub.
const ID_BYTES: usize = 16;

/// Why a request was not taken.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AskError {
    /// Too many denials: none for a while.
    Paused,
    /// Too many requests in a minute, or too many open.
    Busy,
    /// A field has not the form it must have.
    Bad,
    /// No open request of this id that still waits for its values.
    Gone,
    /// The system has no random source.
    Random,
}

impl From<RandomError> for AskError {
    fn from(_: RandomError) -> Self {
        Self::Random
    }
}

/// What the phone is told about its request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Status {
    Waiting,
    Approved {
        device: String,
    },
    Denied,
    /// Over, closed by another approval, or never there.
    Gone,
    /// Asked again too soon.
    TooSoon,
}

/// A revealed request as the PC shows it: without the number, which the person brings from the phone.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Waiting {
    pub id: String,
    pub name: String,
    pub sender: Option<String>,
    /// Time left for the decision.
    pub left: Duration,
}

/// What an approval pairs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Candidate {
    pub name: String,
    pub key: String,
    pub confirm_key: Option<String>,
}

/// What came of an approval.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Approval<E> {
    /// The number was the one of this request. It is shown again as accepted, for the question the phone asks
    /// its person.
    Approved { number: String },
    /// Not the number; so many tries are left.
    Wrong { left: u8 },
    /// Wrong once too often: the request is gone.
    Closed,
    /// No request of this id waits.
    NotWaiting,
    /// The device cannot be added; the request stays open.
    Refused(E),
}

struct Revealed {
    candidate: Candidate,
    number: String,
    wrong: u8,
}

struct Open {
    id: Secret,
    r_hub: String,
    commit: String,
    sender: Option<String>,
    born: Duration,
    asked: Option<Duration>,
    revealed: Option<Revealed>,
}

struct Decided {
    id: Secret,
    /// What the phone is still to fetch, when the answer was yes.
    candidate: Option<Candidate>,
    device: Option<String>,
    /// When the PC decided: the phone has [`LIFETIME`] from then to fetch the answer, also after a late decision.
    since: Duration,
    asked: Option<Duration>,
}

/// Something a sender did at a time.
type Mark = (Option<String>, Duration);

#[derive(Default)]
struct State {
    open: Vec<Open>,
    decided: Vec<Decided>,
    asks: Vec<Mark>,
    denials: Vec<Mark>,
    /// Until when a sender gets no new request.
    paused: Vec<Mark>,
}

impl State {
    fn sweep(&mut self, now: Duration) {
        self.open.retain(|r| {
            let age = now.saturating_sub(r.born);
            age < LIFETIME && (r.revealed.is_some() || age < REVEAL_TIME)
        });
        self.decided
            .retain(|d| now.saturating_sub(d.since) < LIFETIME);
        self.asks
            .retain(|(_, t)| now.saturating_sub(*t) < ASK_WINDOW);
        self.denials
            .retain(|(_, t)| now.saturating_sub(*t) < DENIAL_WINDOW);
        self.paused.retain(|(_, until)| now < *until);
    }

    fn decide(&mut self, open: Open, candidate: Option<Candidate>, now: Duration) {
        if self.decided.len() >= MAX_DECIDED {
            self.decided.remove(0);
        }
        self.decided.push(Decided {
            id: open.id,
            candidate,
            device: None,
            since: now,
            asked: open.asked,
        });
    }

    /// The place of a request that waits for the PC.
    fn waiting_at(&self, id: &str) -> Option<usize> {
        self.open
            .iter()
            .position(|r| r.revealed.is_some() && matches(&r.id, id))
    }
}

fn hex_of(text: &str, bytes: std::ops::RangeInclusive<usize>) -> bool {
    text.len().is_multiple_of(2)
        && bytes.contains(&(text.len() / 2))
        && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// The open pairing requests of one hub.
pub struct PairRequests {
    clock: Arc<dyn Clock>,
    state: Mutex<State>,
}

impl PairRequests {
    #[must_use]
    pub fn new(clock: Arc<dyn Clock>) -> Self {
        Self {
            clock,
            state: Mutex::default(),
        }
    }

    /// The state without what is over.
    fn state(&self) -> (MutexGuard<'_, State>, Duration) {
        let now = self.clock.now();
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        state.sweep(now);
        (state, now)
    }

    /// First step: keep the commitment of a phone. Returns the id of the request and the random value of the hub.
    /// `sender` is who the way to the hub says is asking, when it says so.
    ///
    /// # Errors
    ///
    /// [`AskError`]; nothing is kept then.
    pub fn ask(&self, commit: &str, sender: Option<&str>) -> Result<(String, String), AskError> {
        if !hex_of(commit, 32..=32) {
            return Err(AskError::Bad);
        }
        let (mut state, now) = self.state();
        if state.paused.iter().any(|(who, _)| who.as_deref() == sender) {
            return Err(AskError::Paused);
        }
        let own = state
            .asks
            .iter()
            .filter(|(who, _)| who.as_deref() == sender)
            .count();
        if own >= ASKS || state.asks.len() >= ALL_ASKS {
            return Err(AskError::Busy);
        }
        // A new request of a sender the way names takes the place of its open one: a phone that lost its own
        // asks again. Everyone without a name shares no place.
        let others = state
            .open
            .iter()
            .filter(|r| sender.is_none() || r.sender.as_deref() != sender)
            .count();
        if others >= MAX_OPEN {
            return Err(AskError::Busy);
        }
        let id = Secret::generate(ID_BYTES)?;
        let r_hub = Secret::generate(ID_BYTES)?.to_hex();
        let answer = (id.to_hex(), r_hub.clone());
        state.asks.push((sender.map(str::to_owned), now));
        if sender.is_some() {
            state.open.retain(|r| r.sender.as_deref() != sender);
        }
        state.open.push(Open {
            id,
            r_hub,
            commit: commit.to_owned(),
            sender: sender.map(str::to_owned),
            born: now,
            asked: None,
            revealed: None,
        });
        Ok(answer)
    }

    /// Second step: the values behind the commitment, once. Only now is the request shown at the PC.
    ///
    /// # Errors
    ///
    /// [`AskError::Gone`] for an unknown, late or already revealed request, [`AskError::Bad`] for values that are
    /// not the committed ones or have not their form; the request is dropped then.
    pub fn reveal(
        &self,
        id: &str,
        offer: &Offer<'_>,
        origin: &str,
        hub: &str,
    ) -> Result<(), AskError> {
        let (mut state, _) = self.state();
        let at = state
            .open
            .iter()
            .position(|r| r.revealed.is_none() && matches(&r.id, id))
            .ok_or(AskError::Gone)?;
        // 16 to 64 bytes: at least 128 bit of the phone's own.
        let fits = hex_of(offer.r_phone, 16..=64)
            // The same names the device list takes, and as they are: what was hashed is what is shown.
            && clean_name(offer.name).as_deref() == Some(offer.name)
            && hex_of(offer.key, 65..=65)
            && offer.confirm_key.is_none_or(|k| hex_of(k, 65..=65) && k != offer.key)
            && pair_compare::commitment(offer) == state.open[at].commit;
        if !fits {
            state.open.remove(at);
            return Err(AskError::Bad);
        }
        let number = pair_compare::number(origin, hub, offer, &state.open[at].r_hub);
        state.open[at].revealed = Some(Revealed {
            candidate: Candidate {
                name: offer.name.to_owned(),
                key: offer.key.to_owned(),
                confirm_key: offer.confirm_key.map(str::to_owned),
            },
            number,
            wrong: 0,
        });
        Ok(())
    }

    /// Third step, asked again and again by the phone. The first question after an approval adds the device:
    /// `pair` does it and returns its id. When it cannot any more, the phone is told no.
    pub fn status<E>(
        &self,
        id: &str,
        pair: impl FnOnce(&Candidate) -> Result<String, E>,
    ) -> Status {
        let (mut state, now) = self.state();
        let State { open, decided, .. } = &mut *state;
        if let Some(r) = open.iter_mut().find(|r| matches(&r.id, id)) {
            return if too_soon(&mut r.asked, now) {
                Status::TooSoon
            } else {
                Status::Waiting
            };
        }
        let Some(d) = decided.iter_mut().find(|d| matches(&d.id, id)) else {
            return Status::Gone;
        };
        if too_soon(&mut d.asked, now) {
            return Status::TooSoon;
        }
        if let Some(candidate) = d.candidate.take() {
            d.device = pair(&candidate).ok();
        }
        d.device
            .clone()
            .map_or(Status::Denied, |device| Status::Approved { device })
    }

    /// The requests that wait for a decision, oldest first.
    pub fn waiting(&self) -> Vec<Waiting> {
        let (state, now) = self.state();
        state
            .open
            .iter()
            .filter_map(|r| {
                let revealed = r.revealed.as_ref()?;
                Some(Waiting {
                    id: r.id.to_hex(),
                    name: revealed.candidate.name.clone(),
                    sender: r.sender.clone(),
                    left: LIFETIME.saturating_sub(now.saturating_sub(r.born)),
                })
            })
            .collect()
    }

    /// The person at the PC says yes by typing the number the phone shows. `check` says whether such a device
    /// could be added now, beside those already approved and not fetched yet. An approval
    /// closes every other request, so that a second one cannot let in another.
    pub fn approve<E>(
        &self,
        id: &str,
        typed: &str,
        check: impl FnOnce(&Candidate, &[&Candidate]) -> Result<(), E>,
    ) -> Approval<E> {
        let (mut state, now) = self.state();
        let Some(at) = state.waiting_at(id) else {
            return Approval::NotWaiting;
        };
        let Some(revealed) = state.open[at].revealed.as_mut() else {
            return Approval::NotWaiting;
        };
        if revealed.number != typed {
            revealed.wrong += 1;
            let left = TRIES.saturating_sub(revealed.wrong);
            if left == 0 {
                let closed = state.open.remove(at);
                state.decide(closed, None, now);
                return Approval::Closed;
            }
            return Approval::Wrong { left };
        }
        let (candidate, number) = (revealed.candidate.clone(), revealed.number.clone());
        // Approved and not fetched yet: no devices so far, but their places and keys are taken.
        let promised: Vec<&Candidate> = state
            .decided
            .iter()
            .filter_map(|d| d.candidate.as_ref())
            .collect();
        if let Err(e) = check(&candidate, &promised) {
            return Approval::Refused(e);
        }
        let approved = state.open.remove(at);
        state.decide(approved, Some(candidate), now);
        state.open.clear();
        Approval::Approved { number }
    }

    /// The person at the PC says no. `false`: no such request waits.
    pub fn deny(&self, id: &str) -> bool {
        let (mut state, now) = self.state();
        let Some(at) = state.waiting_at(id) else {
            return false;
        };
        let denied = state.open.remove(at);
        let sender = denied.sender.clone();
        state.decide(denied, None, now);
        state.denials.push((sender.clone(), now));
        let theirs = state.denials.iter().filter(|(who, _)| *who == sender);
        if theirs.count() >= DENIALS {
            state.denials.retain(|(who, _)| *who != sender);
            state.paused.push((sender, now + PAUSE));
        }
        true
    }

    /// How long some sender's new requests are still refused. The way by code or link is not touched by this.
    pub fn paused(&self) -> Option<Duration> {
        let (state, now) = self.state();
        state
            .paused
            .iter()
            .map(|(_, until)| until.saturating_sub(now))
            .max()
    }

    /// The person at the PC takes requests again.
    pub fn lift_pause(&self) {
        let (mut state, _) = self.state();
        state.paused.clear();
        state.denials.clear();
    }
}

/// Was the request asked about less than [`STATUS_EVERY`] ago? Notes the question when not.
fn too_soon(asked: &mut Option<Duration>, now: Duration) -> bool {
    if asked.is_some_and(|last| now.saturating_sub(last) < STATUS_EVERY) {
        return true;
    }
    *asked = Some(now);
    false
}

/// Is `text` the id of this request? Compared without stopping at the first difference.
fn matches(id: &Secret, text: &str) -> bool {
    Secret::from_hex(text, ID_BYTES).is_some_and(|given| given.matches(id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use appkit_core::authn::ManualClock;

    const ORIGIN: &str = "https://pc.example.ts.net";
    const HUB: &str = "00112233445566778899aabbccddeeff";
    const R_PHONE: &str = "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1";

    fn requests() -> (Arc<ManualClock>, PairRequests) {
        let clock = Arc::new(ManualClock::new());
        (clock.clone(), PairRequests::new(clock))
    }

    fn key() -> String {
        format!("04{}", "11".repeat(64))
    }

    fn offer<'a>(name: &'a str, key: &'a str) -> Offer<'a> {
        Offer {
            name,
            key,
            confirm_key: None,
            r_phone: R_PHONE,
        }
    }

    /// A revealed request of `name`.
    fn waiting(r: &PairRequests, name: &str) -> String {
        let key = key();
        let offer = offer(name, &key);
        let (id, _) = r.ask(&pair_compare::commitment(&offer), None).unwrap();
        r.reveal(&id, &offer, ORIGIN, HUB).unwrap();
        id
    }

    /// The number the phone of a waiting request shows.
    fn number_of(r: &PairRequests, id: &str) -> String {
        let (state, _) = r.state();
        let at = state.waiting_at(id).expect("a waiting request");
        state.open[at].revealed.as_ref().unwrap().number.clone()
    }

    fn approve(r: &PairRequests, id: &str, typed: &str) -> Approval<()> {
        r.approve(id, typed, |_, _| Ok(()))
    }

    fn fetch(r: &PairRequests, id: &str) -> Status {
        r.status(id, |c| Ok::<_, ()>(format!("device of {}", c.name)))
    }

    #[test]
    fn a_request_is_approved_with_the_number_of_the_phone_and_paired_when_fetched() {
        let (clock, r) = requests();
        let key = key();
        let offer = offer("Fairphone", &key);
        let (id, r_hub) = r.ask(&pair_compare::commitment(&offer), None).unwrap();
        assert_eq!((id.len(), r_hub.len()), (32, 32));
        assert!(r.waiting().is_empty());
        assert_eq!(approve(&r, &id, "000000"), Approval::NotWaiting);
        assert!(!r.deny(&id));

        r.reveal(&id, &offer, ORIGIN, HUB).unwrap();
        assert_eq!(r.waiting().len(), 1);
        assert_eq!(r.reveal(&id, &offer, ORIGIN, HUB), Err(AskError::Gone));

        let number = pair_compare::number(ORIGIN, HUB, &offer, &r_hub);
        assert_eq!(
            approve(&r, &id, &number),
            Approval::Approved {
                number: number.clone()
            }
        );
        assert_eq!(approve(&r, &id, &number), Approval::NotWaiting);
        let approved = Status::Approved {
            device: "device of Fairphone".into(),
        };
        assert_eq!(fetch(&r, &id), approved);
        // Asked again, the same device: it is added once.
        clock.advance(STATUS_EVERY);
        assert_eq!(
            r.status(&id, |_| -> Result<String, ()> { panic!("paired twice") }),
            approved
        );
    }

    #[test]
    fn an_approval_nobody_fetches_adds_no_device() {
        let (clock, r) = requests();
        let id = waiting(&r, "one");
        let number = number_of(&r, &id);
        assert!(matches!(
            approve(&r, &id, &number),
            Approval::Approved { .. }
        ));
        clock.advance(LIFETIME);
        assert_eq!(
            r.status(&id, |_| -> Result<String, ()> {
                panic!("too late to pair")
            }),
            Status::Gone
        );
    }

    #[test]
    fn a_late_decision_can_still_be_fetched_for_five_minutes() {
        let (clock, r) = requests();
        let yes = waiting(&r, "one");
        let no = waiting(&r, "two");
        clock.advance(LIFETIME - STATUS_EVERY);
        assert!(r.deny(&no));
        let number = number_of(&r, &yes);
        assert!(matches!(
            approve(&r, &yes, &number),
            Approval::Approved { .. }
        ));
        // The phone was in the background while the request's own time ran out.
        clock.advance(LIFETIME - STATUS_EVERY);
        assert_eq!(
            fetch(&r, &yes),
            Status::Approved {
                device: "device of one".into()
            }
        );
        assert_eq!(fetch(&r, &no), Status::Denied);
    }

    #[test]
    fn an_approval_is_checked_against_those_not_fetched_yet() {
        let (_, r) = requests();
        let first = waiting(&r, "one");
        let number = number_of(&r, &first);
        assert!(matches!(
            approve(&r, &first, &number),
            Approval::Approved { .. }
        ));
        let second = waiting(&r, "two");
        let number = number_of(&r, &second);
        let answer = r.approve(&second, &number, |_, promised| {
            let names: Vec<&str> = promised.iter().map(|c| c.name.as_str()).collect();
            assert_eq!(names, ["one"]);
            Err(())
        });
        assert_eq!(answer, Approval::Refused(()));
    }

    #[test]
    fn a_device_that_cannot_be_added_when_fetched_is_told_no() {
        let (_, r) = requests();
        let id = waiting(&r, "one");
        let number = number_of(&r, &id);
        assert!(matches!(
            approve(&r, &id, &number),
            Approval::Approved { .. }
        ));
        assert_eq!(r.status(&id, |_| Err("full")), Status::Denied);
    }

    #[test]
    fn three_wrong_numbers_close_a_request() {
        let (_, r) = requests();
        let id = waiting(&r, "one");
        let other = waiting(&r, "two");
        let wrong = if number_of(&r, &id) == "000000" {
            "000001"
        } else {
            "000000"
        };
        assert_eq!(approve(&r, &id, wrong), Approval::Wrong { left: 2 });
        assert_eq!(approve(&r, &id, ""), Approval::Wrong { left: 1 });
        assert_eq!(approve(&r, &id, wrong), Approval::Closed);
        assert_eq!(approve(&r, &id, wrong), Approval::NotWaiting);
        assert_eq!(fetch(&r, &id), Status::Denied);
        assert_eq!(r.waiting().len(), 1);
        assert_eq!(r.waiting()[0].id, other);
    }

    #[test]
    fn values_that_were_not_committed_to_or_have_not_their_form_drop_the_request() {
        let (clock, r) = requests();
        let key = key();
        let good = offer("Fairphone", &key);
        let commit = pair_compare::commitment(&good);
        let other = offer("Other", &key);
        let (id, _) = r.ask(&commit, None).unwrap();
        assert_eq!(r.reveal(&id, &other, ORIGIN, HUB), Err(AskError::Bad));
        assert_eq!(r.reveal(&id, &good, ORIGIN, HUB), Err(AskError::Gone));

        for bad in [
            offer("x\u{202E}y", &key),
            offer(" Fairphone", &key),
            offer("", &key),
            offer("Fairphone", "04"),
            Offer {
                r_phone: "a1",
                ..good
            },
            Offer {
                confirm_key: Some(&key),
                ..good
            },
        ] {
            clock.advance(ASK_WINDOW);
            let (id, _) = r.ask(&pair_compare::commitment(&bad), None).unwrap();
            assert_eq!(
                r.reveal(&id, &bad, ORIGIN, HUB),
                Err(AskError::Bad),
                "{bad:?}"
            );
        }
        assert_eq!(r.ask("12", None), Err(AskError::Bad));
    }

    #[test]
    fn three_wait_at_once_and_one_per_sender() {
        let (clock, r) = requests();
        let commit = "0".repeat(64);
        let (first, _) = r.ask(&commit, Some("100.64.0.1")).unwrap();
        // The same sender again: the new one takes the place of the old one.
        r.ask(&commit, Some("100.64.0.1")).unwrap();
        assert_eq!(fetch(&r, &first), Status::Gone);
        r.ask(&commit, Some("100.64.0.2")).unwrap();
        r.ask(&commit, None).unwrap();
        assert_eq!(r.ask(&commit, Some("100.64.0.3")), Err(AskError::Busy));
        // Also with every place taken, a sender replaces its own.
        r.ask(&commit, Some("100.64.0.2")).unwrap();
        assert_eq!(r.ask(&commit, None), Err(AskError::Busy));
        // Commitments alone do not hold a place for long.
        clock.advance(REVEAL_TIME);
        r.ask(&commit, Some("100.64.0.1")).unwrap();
    }

    #[test]
    fn asks_are_counted_per_sender_and_all_together() {
        let (clock, r) = requests();
        let commit = "0".repeat(64);
        let ask = |sender: &str| {
            let answer = r.ask(&commit, Some(sender)).map(drop);
            // Make room again; the counts of the minute stay.
            r.state().0.open.clear();
            answer
        };
        for _ in 0..ASKS {
            ask("a").unwrap();
        }
        assert_eq!(ask("a"), Err(AskError::Busy));
        for sender in ["b", "c"] {
            for _ in 0..ASKS {
                ask(sender).unwrap();
            }
        }
        assert_eq!(ask("d"), Err(AskError::Busy), "everyone together");
        clock.advance(ASK_WINDOW);
        ask("a").unwrap();
    }

    #[test]
    fn a_request_and_its_answer_are_gone_after_five_minutes() {
        let (clock, r) = requests();
        let waits = waiting(&r, "one");
        let denied = waiting(&r, "two");
        assert!(r.deny(&denied));
        clock.advance(LIFETIME);
        assert!(r.waiting().is_empty());
        assert_eq!(approve(&r, &waits, "000000"), Approval::NotWaiting);
        assert_eq!(fetch(&r, &waits), Status::Gone);
        assert_eq!(fetch(&r, &denied), Status::Gone);
    }

    #[test]
    fn an_approval_closes_the_other_requests_and_a_failed_one_closes_none() {
        let (_, r) = requests();
        let first = waiting(&r, "one");
        let second = waiting(&r, "two");
        let number = number_of(&r, &second);
        assert_eq!(
            r.approve(&second, &number, |_, _| Err("full")),
            Approval::Refused("full")
        );
        assert_eq!(r.waiting().len(), 2);
        assert!(matches!(
            approve(&r, &second, &number),
            Approval::Approved { .. }
        ));
        assert!(r.waiting().is_empty());
        assert_eq!(fetch(&r, &first), Status::Gone);
        assert_eq!(r.paused(), None);
    }

    #[test]
    fn three_denials_pause_their_sender_until_the_time_is_over_or_the_pc_lifts_it() {
        let (clock, r) = requests();
        let commit = "0".repeat(64);
        let denied = |name: &str| {
            let key = key();
            let offer = offer(name, &key);
            let (id, _) = r
                .ask(&pair_compare::commitment(&offer), Some("foreign"))
                .unwrap();
            r.reveal(&id, &offer, ORIGIN, HUB).unwrap();
            assert!(r.deny(&id));
            assert_eq!(fetch(&r, &id), Status::Denied);
        };
        for name in ["one", "two", "three"] {
            denied(name);
        }
        assert_eq!(r.paused(), Some(PAUSE));
        assert_eq!(r.ask(&commit, Some("foreign")), Err(AskError::Paused));
        r.ask(&commit, Some("own"))
            .expect("others are not paused with it");
        r.lift_pause();
        clock.advance(REVEAL_TIME);
        r.ask(&commit, Some("foreign")).unwrap();

        for name in ["four", "five", "six"] {
            clock.advance(ASK_WINDOW);
            denied(name);
        }
        assert_eq!(r.ask(&commit, Some("foreign")), Err(AskError::Paused));
        clock.advance(PAUSE);
        r.ask(&commit, Some("foreign")).unwrap();
    }

    #[test]
    fn the_status_is_answered_every_two_seconds_at_most() {
        let (clock, r) = requests();
        let id = waiting(&r, "one");
        assert_eq!(fetch(&r, &id), Status::Waiting);
        assert_eq!(fetch(&r, &id), Status::TooSoon);
        clock.advance(STATUS_EVERY);
        assert_eq!(fetch(&r, &id), Status::Waiting);
        assert_eq!(fetch(&r, "00000000000000000000000000000000"), Status::Gone);
        assert_eq!(fetch(&r, "zz"), Status::Gone);
    }
}
