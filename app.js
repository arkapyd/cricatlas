// ===================== CRICKET ATLAS · app.js =====================
// Solo play against the engine, plus online play against real people.
//
// Online play has no game server. Each player's browser verifies its own moves
// against Wikipedia, and database.rules.json referees everything a database can
// check: whose turn it is, the chain letter, repeats, lives, timeouts, results.

if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(err => console.log('service worker failed', err));
}

// ===================== AUDIO =====================
const clickSound = new Audio('audio/ui_click.mp3');
const correctSound = new Audio('audio/bat_hit.mp3');
const wrongSound = new Audio('audio/crowd_groan.mp3');

correctSound.volume = 0.7;
wrongSound.volume = 0.7;

// mobile browsers block audio until a user gesture. on the first interaction,
// briefly play+pause each clip to unlock the audio elements so later sound
// effects (moves, revives) actually fire.
let audioUnlocked = false;
function unlockAudio() {
    if (audioUnlocked) return;
    audioUnlocked = true;
    [clickSound, correctSound, wrongSound].forEach(a => {
        try { a.play().then(() => { a.pause(); a.currentTime = 0; }).catch(() => {}); } catch (e) {}
    });
}
['pointerdown', 'touchstart', 'click', 'keydown'].forEach(evt =>
    document.addEventListener(evt, unlockAudio, { once: true, passive: true }));

function playSound(audioElement) {
    audioElement.currentTime = 0;
    audioElement.play().catch(err => console.log('audio playback blocked until user interaction', err));
}

function muteGameAudio() { [clickSound, correctSound, wrongSound].forEach(a => { a.muted = true; }); }
function unmuteGameAudio() { [clickSound, correctSound, wrongSound].forEach(a => { a.muted = false; }); }

// ===================== FIREBASE =====================
const firebaseConfig = {
    apiKey: "AIzaSyDW0Byc-pyqmjrfzVy9ZRrjjuQ6Oa4SDmk",
    authDomain: "cricatlas.firebaseapp.com",
    databaseURL: "https://cricatlas-default-rtdb.asia-southeast1.firebasedatabase.app/",
    projectId: "cricatlas",
    storageBucket: "cricatlas.firebasestorage.app",
    messagingSenderId: "858714427166",
    appId: "1:858714427166:web:deac448d834d22bafa430f",
    measurementId: "G-ZS4RDHBNMT"
};

firebase.initializeApp(firebaseConfig);
const auth = firebase.auth();
const db = firebase.database();
const TS = firebase.database.ServerValue.TIMESTAMP;

// estimate of the server clock, so both players' turn clocks agree
let serverOffset = 0;
db.ref('.info/serverTimeOffset').on('value', s => { serverOffset = s.val() || 0; });
function serverNow() { return Date.now() + serverOffset; }

// ===================== MONETIZATION =====================
let gamesCompleted = 0;
let rewardedAdsUsed = 0;
const MAX_REWARDS = 3;

window.adBreak = window.adBreak || function (o) {
    console.log("ad api not found or blocked. skipping ad logic.");
    if (o.adViewed) o.adViewed();
    if (o.afterAd) o.afterAd();
};

// ===================== STATE =====================
// solo + shared
let isMultiplayer = false;
let currentLetter = '';
let usedPlayers = new Set();
let lives = 3;
let score = 0;
let turnTimer = null;
let timeLeft = 60;

let playersCatalog = [];
let currentMode = 'easy';
let currentCategory = 'general';

// account
let currentUser = null;
let totalUserCP = 0;
let cpRef = null;

// online
const TURN_MS = 60000;           // each turn's clock
const CLAIM_AFTER_MS = 75000;    // must equal the 75000 in database.rules.json
const LOBBY_TTL_MS = 60000;      // a ranked lobby entry older than this is ignored
const LOBBY_REFRESH_MS = 40000;  // a waiting host re-posts itself this often
const ROOM_TTL_MS = 3600000;     // must equal the 3600000 in database.rules.json

function blankMatch() {
    return {
        gameId: null, ref: null, onValue: null, state: null,
        me: null, opp: null,
        rendered: 0, seenEventAt: 0,
        clockKey: '', clockTimer: null,
        submitting: false, reporting: false, finished: false
    };
}
const mp = blankMatch();
let hosting = null;     // a match we created and are waiting in
let lobbyBusy = false;

let deferredPrompt;     // pwa install prompt
let messageResetTimer = null;

// ===================== UI ELEMENTS =====================
const authView = document.getElementById('auth-view');
const welcomeView = document.getElementById('welcome-view');
const lobbyView = document.getElementById('lobby-view');
const gameView = document.getElementById('game-view');

const mainMenu = document.getElementById('main-menu');

const btnOffline = document.getElementById('btn-offline');
const btnOnline = document.getElementById('btn-online');
const btnBackLobby = document.getElementById('back-from-lobby-btn');
const btnReturnMain = document.getElementById('btn-return-main');
const installAppBtn = document.getElementById('install-app-btn');

const reviveContainer = document.getElementById('revive-container');
const revivesLeftEl = document.getElementById('revives-left');
const rewardAdBtn = document.getElementById('reward-ad-btn');
const declineReviveBtn = document.getElementById('decline-revive-btn');

const btnCreatePrivate = document.getElementById('btn-create-private');
const btnJoinPrivate = document.getElementById('btn-join-private');
const privateCodeInput = document.getElementById('private-code-input');
const privateCodeDisplay = document.getElementById('private-code-display');
const privateDesc = document.getElementById('private-desc');

const leaveConfirmModal = document.getElementById('leave-confirm-modal');
const leaveYesBtn = document.getElementById('leave-yes-btn');
const leaveNoBtn = document.getElementById('leave-no-btn');

const diffTabs = document.querySelectorAll('.diff-btn');
const catTabs = document.querySelectorAll('.cat-btn');

const loginBtn = document.getElementById('google-login-btn');
const logoutBtn = document.getElementById('logout-btn');
const findMatchBtn = document.getElementById('find-match-btn');
const lobbyStatus = document.getElementById('lobby-status');
const playerNameDisplay = document.getElementById('player-name-display');
const lobbyPlayerName = document.getElementById('lobby-player-name');
const userCpDisplay = document.getElementById('user-cp-display');

const opponentNameEl = document.getElementById('opponent-name');
const opponentLivesEl = document.getElementById('opponent-lives');
const yourLivesEl = document.getElementById('your-lives');
const turnIndicator = document.getElementById('turn-indicator');
const statusBox = document.getElementById('game-status');
const timerDisplay = document.getElementById('timer-display');
const playInputGroup = document.getElementById('play-input-group');
const gameOverPanel = document.getElementById('game-over-panel');
const playerInput = document.getElementById('player-input');
const submitBtn = document.getElementById('submit-btn');
const messageEl = document.getElementById('message');
const chainList = document.getElementById('chain-list');
const scoreEl = document.getElementById('score');

// ===================== MODES & HELP TEXT =====================
const difficultyDesc = {
    easy: "standard name chain. initials are accepted.",
    medium: "strict first names required. initials blocked.",
    hard: "extreme strictness. exact full birth names required."
};

const categoryDesc = {
    general: "any verified cricketer is valid.",
    intl: "international experience required.",
    domestic: "domestic experience only.",
    men: "restricted to male cricketers.",
    women: "restricted to female cricketers."
};

const CATEGORY_LABELS = { general: 'General', intl: 'International', domestic: 'Domestic', men: 'Men', women: 'Women' };

function updateHelpText() {
    const helpBox = document.getElementById('mode-help-text');
    if (!helpBox) return;
    const mode = difficultyDesc[currentMode] ? currentMode : 'easy';
    const cat = categoryDesc[currentCategory] ? currentCategory : 'general';
    helpBox.style.opacity = '0';
    setTimeout(() => {
        helpBox.innerHTML = `<span style="color: var(--accent); font-weight: bold;">${mode} (${cat}):</span> ${difficultyDesc[mode]} ${categoryDesc[cat]}`;
        helpBox.style.opacity = '1';
    }, 150);
    updatePrivateDesc();
}

function bindFastTap(element, callback) {
    if (!element) return;
    let touchHandled = false;
    element.addEventListener('touchstart', (e) => {
        touchHandled = true;
        callback(e);
    }, { passive: true });
    element.addEventListener('click', (e) => {
        if (!touchHandled) callback(e);
        touchHandled = false;
    });
}

function myFirstName() {
    const full = (currentUser && currentUser.displayName) || 'player';
    return (full.trim().split(/\s+/)[0] || 'player').slice(0, 40);
}

function escapeHtml(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function hearts(n) {
    const k = Math.max(0, Math.min(3, n || 0));
    return '♥'.repeat(k) + '♡'.repeat(3 - k);
}

// ===================== AUTH =====================
auth.onAuthStateChanged(user => {
    if (cpRef) { cpRef.off(); cpRef = null; }

    if (user) {
        currentUser = user;
        const firstName = myFirstName();
        playerNameDisplay.textContent = firstName;
        lobbyPlayerName.textContent = firstName;

        cpRef = db.ref(`users/${user.uid}/cp`);
        cpRef.on('value', snap => {
            totalUserCP = snap.val() || 0;
            userCpDisplay.textContent = `${parseFloat(totalUserCP).toFixed(1)} CP`;
            updateCareerDisplay(totalUserCP);
            applyModeLocks(totalUserCP);
        }, err => console.warn('[engine] cp listener closed:', err));

        authView.style.display = 'none';
        welcomeView.style.display = 'block';
        preloadCatalog();
    } else {
        leaveOnlineQuietly();
        currentUser = null;
        welcomeView.style.display = 'none';
        lobbyView.style.display = 'none';
        gameView.style.display = 'none';
        authView.style.display = 'flex';
    }
});

loginBtn.addEventListener('click', () => {
    playSound(clickSound);
    auth.signInWithPopup(new firebase.auth.GoogleAuthProvider());
});

logoutBtn.addEventListener('click', () => {
    playSound(clickSound);
    auth.signOut();
});

window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    if (installAppBtn) installAppBtn.classList.remove('hide-element');
});

if (installAppBtn) {
    installAppBtn.addEventListener('click', async () => {
        playSound(clickSound);
        if (deferredPrompt) {
            deferredPrompt.prompt();
            const { outcome } = await deferredPrompt.userChoice;
            if (outcome === 'accepted') installAppBtn.classList.add('hide-element');
            deferredPrompt = null;
        }
    });
}

// ===================== NAVIGATION =====================
btnOnline.addEventListener('click', () => {
    playSound(clickSound);
    if (!currentUser) return;
    isMultiplayer = true;
    welcomeView.style.display = 'none';
    lobbyView.style.display = 'flex';
    resetLobbyUi();
    ensurePlayersCatalog();
});

function returnToMainMenu() {
    const wasInGame = gameView.style.display === 'flex' || gameView.style.display === 'block';

    const executeReturn = () => {
        leaveOnlineQuietly();
        isMultiplayer = false;
        lobbyView.style.display = 'none';
        gameView.style.display = 'none';
        welcomeView.style.display = 'block';
        mainMenu.style.display = 'block';
        stopTimer();
        resetLobbyUi();
    };

    if (wasInGame) {
        gamesCompleted++;
        if (gamesCompleted % 3 === 0) {
            window.adBreak({
                type: 'next',
                name: 'interstitial_ad',
                beforeAd: () => {
                    muteGameAudio();
                    stopTimer();
                },
                afterAd: () => {
                    unmuteGameAudio();
                    executeReturn();
                }
            });
            return;
        }
    }

    executeReturn();
}

btnBackLobby.addEventListener('click', () => { playSound(clickSound); returnToMainMenu(); });
btnReturnMain.addEventListener('click', () => { playSound(clickSound); returnToMainMenu(); });

diffTabs.forEach(tab => tab.addEventListener('click', (e) => {
    playSound(clickSound);
    diffTabs.forEach(t => t.classList.remove('active'));
    e.currentTarget.classList.add('active');
    const val = e.currentTarget.getAttribute('data-mode') || e.currentTarget.textContent;
    currentMode = val.toLowerCase().trim();
    updateHelpText();
}));

catTabs.forEach(tab => tab.addEventListener('click', (e) => {
    const btn = e.currentTarget;
    const cat = (btn.getAttribute('data-category') || 'general').toLowerCase().trim();

    if (btn.classList.contains('locked') || !isModeUnlocked(cat, totalUserCP)) {
        playSound(wrongSound);
        showModeLockHint(cat);
        return;
    }

    playSound(clickSound);
    catTabs.forEach(t => t.classList.remove('active'));
    btn.classList.add('active');
    currentCategory = cat;
    updateHelpText();
}));

// ===================== CAREER MODAL =====================
const careerCard = document.querySelector('.career');
const careerModal = document.getElementById('career-modal');
const careerModalClose = document.getElementById('career-modal-close');

function openCareerModal() {
    playSound(clickSound);
    renderCareerLadder(totalUserCP);
    if (careerModal) careerModal.classList.remove('hide-element');
}
function closeCareerModal() {
    playSound(clickSound);
    if (careerModal) careerModal.classList.add('hide-element');
}
if (careerCard) careerCard.addEventListener('click', openCareerModal);
if (careerModalClose) careerModalClose.addEventListener('click', closeCareerModal);
if (careerModal) careerModal.addEventListener('click', (e) => { if (e.target === careerModal) closeCareerModal(); });

// ===================== RESET CAREER =====================
const resetCareerBtn = document.getElementById('reset-career-btn');
const resetConfirmModal = document.getElementById('reset-confirm-modal');
const resetNoBtn = document.getElementById('reset-no-btn');
const resetYesBtn = document.getElementById('reset-yes-btn');

if (resetCareerBtn) resetCareerBtn.addEventListener('click', () => {
    playSound(clickSound);
    if (resetConfirmModal) resetConfirmModal.classList.remove('hide-element');
});
if (resetNoBtn) resetNoBtn.addEventListener('click', () => {
    playSound(clickSound);
    if (resetConfirmModal) resetConfirmModal.classList.add('hide-element');
});
if (resetYesBtn) resetYesBtn.addEventListener('click', () => {
    playSound(clickSound);
    if (resetConfirmModal) resetConfirmModal.classList.add('hide-element');
    resetCareerProgress();
});
if (resetConfirmModal) resetConfirmModal.addEventListener('click', (e) => {
    if (e.target === resetConfirmModal) resetConfirmModal.classList.add('hide-element');
});

// ===================== DELETE ACCOUNT =====================
const deleteAccountBtn = document.getElementById('delete-account-btn');
const deleteConfirmModal = document.getElementById('delete-confirm-modal');
const deleteNoBtn = document.getElementById('delete-no-btn');
const deleteYesBtn = document.getElementById('delete-yes-btn');

if (deleteAccountBtn) deleteAccountBtn.addEventListener('click', () => {
    playSound(clickSound);
    if (deleteConfirmModal) deleteConfirmModal.classList.remove('hide-element');
});
if (deleteNoBtn) deleteNoBtn.addEventListener('click', () => {
    playSound(clickSound);
    if (deleteConfirmModal) deleteConfirmModal.classList.add('hide-element');
});
if (deleteConfirmModal) deleteConfirmModal.addEventListener('click', (e) => {
    if (e.target === deleteConfirmModal) deleteConfirmModal.classList.add('hide-element');
});
if (deleteYesBtn) deleteYesBtn.addEventListener('click', () => {
    playSound(clickSound);
    if (deleteConfirmModal) deleteConfirmModal.classList.add('hide-element');
    deleteAccountAndData();
});

function showDeleteStatus(msg, ok) {
    if (!deleteAccountBtn) return;
    deleteAccountBtn.textContent = msg;
    deleteAccountBtn.disabled = (ok === null);
    deleteAccountBtn.style.color = ok === false ? 'var(--loss)' : 'var(--ink-mute)';
    if (ok !== null) {
        setTimeout(() => {
            deleteAccountBtn.textContent = 'Delete account and data';
            deleteAccountBtn.disabled = false;
            deleteAccountBtn.style.color = '';
        }, 3200);
    }
}

// removes every match you played: concedes any left open, then deletes them
async function removeMyMatchRecords(uid) {
    let ids = [];
    try {
        const snap = await db.ref(`users/${uid}/games`).once('value');
        ids = Object.keys(snap.val() || {});
    } catch (e) { return; }

    await Promise.all(ids.map(async id => {
        const ref = db.ref(`games/${id}`);
        try {
            const snap = await ref.once('value');
            const g = snap.val();
            if (!g) return;
            if ((g.status === 'playing' || g.status === 'revive') && g.p1 && g.p2) {
                const opp = g.p1.uid === uid ? g.p2.uid : g.p1.uid;
                await ref.update({ status: 'finished', winner: opp, endReason: 'forfeit' });
            }
            await ref.remove();
        } catch (e) { /* already gone, or not removable */ }
    }));
}

async function deleteAccountAndData() {
    const user = auth.currentUser;
    if (!user) { showDeleteStatus('signed out — nothing to delete', false); return; }

    showDeleteStatus('deleting…', null);
    leaveOnlineQuietly();
    // drop the CP listener first: it errors the moment the node and user are gone
    if (cpRef) { cpRef.off(); cpRef = null; }

    try {
        await removeMyMatchRecords(user.uid);
        await db.ref(`users/${user.uid}`).remove();
        try {
            await user.delete();
        } catch (err) {
            // google demands a fresh sign-in before destructive account changes
            if (err && err.code === 'auth/requires-recent-login') {
                await user.reauthenticateWithPopup(new firebase.auth.GoogleAuthProvider());
                await auth.currentUser.delete();
            } else {
                throw err;
            }
        }
        localStorage.removeItem('atlas_offline_save');
        totalUserCP = 0;
        // onAuthStateChanged drops the player back to the sign-in screen
    } catch (err) {
        console.warn('[engine] account deletion failed:', err);
        showDeleteStatus('⚠ deletion failed — try again', false);
    }
}

// ===================== LEAVE / FORFEIT (online) =====================
if (leaveNoBtn) leaveNoBtn.addEventListener('click', () => {
    playSound(clickSound);
    leaveConfirmModal.classList.add('hide-element');
});
if (leaveYesBtn) leaveYesBtn.addEventListener('click', async () => {
    playSound(clickSound);
    leaveConfirmModal.classList.add('hide-element');
    if (isMultiplayer) {
        await mpConcede('forfeit');
        returnToMainMenu();
    }
});
if (leaveConfirmModal) leaveConfirmModal.addEventListener('click', (e) => {
    if (e.target === leaveConfirmModal) leaveConfirmModal.classList.add('hide-element');
});

// ===================== CAREER POINTS =====================
async function awardCP(extract, demo) {
    if (!currentUser) return 0;

    let baseCp = 1;
    if (!demo.isIntl) {
        baseCp = demo.isWomen ? 4 : 3;
    }

    const activeStart = estimateEra(extract) || 2024;

    let multiplier = 1;
    if (activeStart < 1980) multiplier = 1.5;
    else if (activeStart < 2000) multiplier = 1.3;
    else if (activeStart <= 2010) multiplier = 1.1;

    return parseFloat((baseCp * multiplier).toFixed(1));
}

// db rules cap each write at one move's worth, so CP is added move by move
function addCareerPoints(cp) {
    if (!currentUser || !(cp > 0)) return;
    db.ref(`users/${currentUser.uid}/cp`).transaction(cur => (cur || 0) + cp)
        .catch(e => console.warn('[engine] cp write failed:', e));
}

function saveOfflineState() {
    if (isMultiplayer || lives <= 0) {
        localStorage.removeItem('atlas_offline_save');
        return;
    }
    const state = {
        score,
        lives,
        currentLetter,
        usedPlayers: Array.from(usedPlayers),
        currentMode,
        currentCategory,
        chainHtml: chainList.innerHTML
    };
    localStorage.setItem('atlas_offline_save', JSON.stringify(state));
}

// ===================== SOLO TIMER =====================
function startTimer() {
    clearInterval(turnTimer);
    timeLeft = 60;
    timerDisplay.textContent = timeLeft;
    timerDisplay.classList.remove('timer-danger');

    turnTimer = setInterval(() => {
        timeLeft--;
        timerDisplay.textContent = timeLeft;
        if (timeLeft <= 10) timerDisplay.classList.add('timer-danger');

        if (timeLeft <= 0) {
            clearInterval(turnTimer);
            handleTimeout();
        }
    }, 1000);
}

function stopTimer() {
    clearInterval(turnTimer);
    timerDisplay.textContent = '--';
    timerDisplay.classList.remove('timer-danger');
}

// continue the turn timer from wherever it left off (used after a no-fault
// clarification, so the player isn't handed a fresh 60s for the app's ambiguity)
function resumeTimer() {
    clearInterval(turnTimer);
    if (typeof timeLeft !== 'number' || timeLeft <= 0) { startTimer(); return; }
    timerDisplay.textContent = timeLeft;
    timerDisplay.classList.toggle('timer-danger', timeLeft <= 10);
    turnTimer = setInterval(() => {
        timeLeft--;
        timerDisplay.textContent = timeLeft;
        if (timeLeft <= 10) timerDisplay.classList.add('timer-danger');
        if (timeLeft <= 0) {
            clearInterval(turnTimer);
            handleTimeout();
        }
    }, 1000);
}

// ===================== SOLO GAME OVER & REVIVE =====================
function triggerGameOver() {
    stopTimer();
    playInputGroup.classList.add('hide-element');
    gameOverPanel.classList.remove('hide-element');
    btnReturnMain.classList.remove('hide-element');
    localStorage.removeItem('atlas_offline_save');

    if (lives > 0) {
        if (reviveContainer) reviveContainer.classList.add('hide-element');
        finalizeGameOver();
    } else if (rewardedAdsUsed < MAX_REWARDS && reviveContainer) {
        reviveContainer.classList.remove('hide-element');
        if (revivesLeftEl) revivesLeftEl.textContent = MAX_REWARDS - rewardedAdsUsed;
    } else {
        if (reviveContainer) reviveContainer.classList.add('hide-element');
        finalizeGameOver();
    }
}

function finalizeGameOver() {
    if (reviveContainer) reviveContainer.classList.add('hide-element');
    statusBox.textContent = "OVER";
    statusBox.style.color = "var(--loss)";
}

if (rewardAdBtn) {
    rewardAdBtn.addEventListener('click', () => {
        playSound(clickSound);
        window.adBreak({
            type: 'reward',
            name: 'extra_life',
            beforeAd: () => {
                muteGameAudio();
                if (!isMultiplayer) stopTimer();
            },
            afterAd: () => {
                unmuteGameAudio();
            },
            beforeReward: (showAdFn) => { showAdFn(); },
            adDismissed: () => {
                unmuteGameAudio();
                setSystemMessage("ad skipped. no revive.", true);
            },
            adViewed: async () => {
                unmuteGameAudio();
                if (isMultiplayer) {
                    reviveContainer.classList.add('hide-element');
                    await mpRevive();
                    return;
                }
                rewardedAdsUsed++;
                lives = 1;
                updateLivesDisplay();
                gameOverPanel.classList.add('hide-element');
                reviveContainer.classList.add('hide-element');
                playInputGroup.classList.remove('hide-element');

                // clear the game-over splash left on the letter box
                statusBox.style.color = '';
                statusBox.textContent = currentLetter ? currentLetter.toUpperCase() : '…';

                playerInput.disabled = false; submitBtn.disabled = false; playerInput.focus();
                turnIndicator.textContent = "YOUR TURN";
                turnIndicator.style.color = "var(--win)";
                setSystemMessage("revived via ad! your turn.", false);
                startTimer();
            }
        });
    });
}

if (declineReviveBtn) {
    declineReviveBtn.addEventListener('click', () => {
        playSound(clickSound);
        if (isMultiplayer) { mpConcede('lives'); return; }
        finalizeGameOver();
    });
}

async function handleTimeout() {
    playSound(wrongSound);
    lives--;
    updateLivesDisplay();
    if (lives <= 0) {
        setSystemMessage(`time's up! out of lives.`, true);
        triggerGameOver();
    } else {
        setSystemMessage(`time's up! lost a life and your turn. cpu will play.`, true);
        playerInput.disabled = true; submitBtn.disabled = true;
        saveOfflineState();
        setTimeout(computerTurn, 1500);
    }
}

// ===================== DASHBOARD TABS =====================
const tabBtns = document.querySelectorAll('.tab-btn:not(.diff-btn):not(.cat-btn)');
const tabPanes = document.querySelectorAll('.tab-pane');

tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
        playSound(clickSound);
        tabBtns.forEach(b => b.classList.remove('active'));
        tabPanes.forEach(p => {
            p.classList.remove('active-pane');
            p.classList.add('hide-element');
        });

        btn.classList.add('active');

        const targetId = btn.getAttribute('data-target');
        if (targetId) {
            const targetPane = document.getElementById(targetId);
            if (targetPane) {
                targetPane.classList.remove('hide-element');
                targetPane.classList.add('active-pane');
            }
        }
    });
});

// ===================== CAREER LADDER =====================
const careerTiers = [
    { name: "gully cricketer", threshold: 0 },
    { name: "school cricketer", threshold: 25 },
    { name: "school captain", threshold: 60 },
    { name: "local club cricketer", threshold: 110 },
    { name: "local club captain", threshold: 180 },
    { name: "city cricketer", threshold: 280 },
    { name: "city captain", threshold: 420 },
    { name: "district cricketer", threshold: 600 },
    { name: "district captain", threshold: 850 },
    { name: "state franchise cricketer", threshold: 1200 },
    { name: "state franchise captain", threshold: 1650 },
    { name: "state team cricketer", threshold: 2200 },
    { name: "state team captain", threshold: 2900 },
    { name: "zonal team cricketer", threshold: 3750 },
    { name: "zonal team captain", threshold: 4700 },
    { name: "national franchise cricketer", threshold: 5750 },
    { name: "national franchise captain", threshold: 6850 },
    { name: "international franchise cricketer", threshold: 7950 },
    { name: "international franchise captain", threshold: 8900 },
    { name: "national team player", threshold: 9450 },
    { name: "national team captain", threshold: 10000 }
];

// special categories unlock at the listed tier; general is always available
const MODE_UNLOCKS = {
    women:    { threshold: 60,   tier: "school captain" },
    men:      { threshold: 180,  tier: "local club captain" },
    domestic: { threshold: 850,  tier: "district captain" },
    intl:     { threshold: 1650, tier: "state franchise captain" }
};
const MODE_LABELS = { women: "Women only", men: "Men only", domestic: "Domestic only", intl: "International only" };

function isModeUnlocked(cat, cp) {
    const req = MODE_UNLOCKS[cat];
    if (!req) return true;
    return (cp || 0) >= req.threshold;
}

function showModeLockHint(cat) {
    const req = MODE_UNLOCKS[cat];
    const help = document.getElementById('mode-help-text');
    if (!req || !help) return;
    help.style.opacity = '0';
    setTimeout(() => {
        help.innerHTML = `<span>🔒 locked:</span> ${MODE_LABELS[cat]} unlocks at ${req.tier} (${req.threshold} CP).`;
        help.style.opacity = '1';
    }, 120);
}

function applyModeLocks(cp) {
    catTabs.forEach(btn => {
        const cat = (btn.getAttribute('data-category') || 'general').toLowerCase().trim();
        btn.classList.toggle('locked', !isModeUnlocked(cat, cp));
    });
    if (!isModeUnlocked(currentCategory, cp)) {
        currentCategory = 'general';
        catTabs.forEach(b =>
            b.classList.toggle('active', (b.getAttribute('data-category') || '').toLowerCase() === 'general'));
        updateHelpText();
    }
}

// wipes career progress: CP to 0, rank reset, special modes re-locked
function resetCareerProgress() {
    totalUserCP = 0;
    if (userCpDisplay) userCpDisplay.textContent = '0.0 CP';
    currentCategory = 'general';
    updateCareerDisplay(0);
    applyModeLocks(0);

    if (!currentUser) { showResetStatus("signed out — nothing to reset", false); return; }

    showResetStatus("resetting…", null);
    db.ref(`users/${currentUser.uid}/cp`).set(0)
        .then(() => showResetStatus("✓ career reset in the cloud", true))
        .catch(err => {
            console.warn('[engine] cloud cp reset failed (db rules?):', err);
            showResetStatus("⚠ cloud reset blocked — check db rules", false);
        });
}

// transient feedback on the reset button. ok: true=success, false=error, null=in-progress
function showResetStatus(msg, ok) {
    const btn = document.getElementById('reset-career-btn');
    if (!btn) return;
    btn.textContent = msg;
    btn.disabled = (ok === null);
    btn.style.color = ok === true ? 'var(--green)' : (ok === false ? 'var(--loss)' : 'var(--ink-mute)');
    btn.style.borderColor = ok === true ? 'var(--green)' : 'var(--loss)';
    if (ok !== null) {
        setTimeout(() => {
            btn.textContent = 'Reset career progress';
            btn.disabled = false;
            btn.style.color = '';
            btn.style.borderColor = '';
        }, 2600);
    }
}

function renderCareerLadder(cp) {
    const ladder = document.getElementById('career-ladder');
    if (!ladder) return;

    let curIdx = 0;
    for (let i = 0; i < careerTiers.length; i++) {
        if (cp >= careerTiers[i].threshold) curIdx = i; else break;
    }

    const unlockByThreshold = {};
    Object.entries(MODE_UNLOCKS).forEach(([mode, r]) => { unlockByThreshold[r.threshold] = mode; });

    ladder.innerHTML = careerTiers.map((tier, i) => {
        const reached = cp >= tier.threshold;
        const isCurrent = i === curIdx;
        const mode = unlockByThreshold[tier.threshold];
        const badge = mode
            ? `<span class="ladder-unlock ${reached ? 'got' : ''}">${reached ? '🔓' : '🔒'} ${MODE_LABELS[mode]}</span>`
            : '';
        return `<div class="ladder-row ${reached ? 'reached' : 'locked'} ${isCurrent ? 'current' : ''}">
            <div class="ladder-main">
                <span class="ladder-name">${tier.name}</span>
                <span class="ladder-cp">${tier.threshold} CP</span>
            </div>${badge}
        </div>`;
    }).join('');

    const curEl = ladder.querySelector('.ladder-row.current');
    if (curEl) setTimeout(() => { try { curEl.scrollIntoView({ block: 'center' }); } catch (e) {} }, 60);
}

function updateCareerDisplay(totalCp) {
    let currentTierIndex = 0;
    for (let i = 0; i < careerTiers.length; i++) {
        if (totalCp >= careerTiers[i].threshold) currentTierIndex = i;
        else break;
    }

    const currentTier = careerTiers[currentTierIndex];
    const nextTier = careerTiers[currentTierIndex + 1];

    document.getElementById('career-rank-title').textContent = currentTier.name;
    document.getElementById('career-cp-value').textContent = parseFloat(totalCp).toFixed(1);

    const fillEl = document.getElementById('career-progress-fill');

    if (nextTier) {
        const cpNeeded = nextTier.threshold - totalCp;
        const tierRange = nextTier.threshold - currentTier.threshold;
        const cpEarnedInTier = totalCp - currentTier.threshold;
        fillEl.style.width = `${(cpEarnedInTier / tierRange) * 100}%`;
        document.getElementById('next-rank-title').textContent = nextTier.name;
        document.getElementById('cp-remaining-text').textContent = `(${parseFloat(cpNeeded).toFixed(1)} cp needed)`;
    } else {
        fillEl.style.width = '100%';
        document.getElementById('next-rank-title').textContent = "max rank reached";
        document.getElementById('cp-remaining-text').textContent = "";
    }

    const unlockNote = document.getElementById('next-unlock-note');
    if (unlockNote) {
        const nextUnlock = nextTier
            ? Object.entries(MODE_UNLOCKS).find(([, r]) => r.threshold === nextTier.threshold)
            : null;
        if (nextUnlock) {
            unlockNote.textContent = `🔓 Next level unlocks ${MODE_LABELS[nextUnlock[0]]}`;
            unlockNote.classList.remove('hide-element');
        } else {
            unlockNote.classList.add('hide-element');
        }
    }
}

function updateLivesDisplay() {
    yourLivesEl.textContent = hearts(lives);
}

// ===================== SOLO: START A GAME =====================
btnOffline.addEventListener('click', () => {
    playSound(clickSound);
    isMultiplayer = false;
    rewardedAdsUsed = 0;

    // a locked category can never be played — fall back to general
    if (!isModeUnlocked(currentCategory, totalUserCP)) currentCategory = 'general';
    if (!difficultyDesc[currentMode]) currentMode = 'easy';
    if (!categoryDesc[currentCategory]) currentCategory = 'general';

    welcomeView.style.display = 'none';
    gameView.style.display = 'flex';
    playInputGroup.classList.remove('hide-element');
    gameOverPanel.classList.add('hide-element');
    btnReturnMain.classList.remove('hide-element');
    if (reviveContainer) reviveContainer.classList.add('hide-element');
    opponentNameEl.textContent = 'CPU';
    opponentLivesEl.classList.add('hide-element');
    statusBox.style.color = '';
    statusBox.textContent = '…';

    // every offline game is a fresh start
    localStorage.removeItem('atlas_offline_save');
    lives = 3; score = 0; currentLetter = '';
    usedPlayers.clear();
    chainList.innerHTML = '';
    scoreEl.textContent = score;
    updateLivesDisplay();
    playerInput.value = '';

    // meta enrichment only feeds the category filters, so general mode skips
    // the download (player_meta grows with every verified cricketer)
    const needsMeta = currentCategory !== 'general';
    const metaPromise = (needsMeta && navigator.onLine)
        ? Promise.race([
            db.ref('player_meta').once('value').then(s => (s && s.val()) || {}),
            new Promise(res => setTimeout(() => res({}), 8000))
          ]).catch(() => ({}))
        : Promise.resolve({});

    loadCatalogData().then(async (data) => {
        if (!data) {
            setSystemMessage("player database unavailable.", true);
            turnIndicator.textContent = "LOAD FAILED"; turnIndicator.style.color = "var(--loss)";
            statusBox.textContent = "!";
            return;
        }

        const metaMap = await metaPromise;
        playersCatalog = buildCatalog(data, metaMap);

        playerInput.disabled = true;
        submitBtn.disabled = true;
        turnIndicator.textContent = `MODE: ${currentMode}`;
        turnIndicator.style.color = "var(--text)";
        setSystemMessage("engine initialized. cpu will start.", false);
        setTimeout(computerTurn, 800);
    }).catch(err => {
        console.error('[engine] catalog load failed:', err);
        setSystemMessage("couldn't load the player database. connect once so it can cache for offline, then retry.", true);
        turnIndicator.textContent = "LOAD FAILED"; turnIndicator.style.color = "var(--loss)";
        statusBox.textContent = "!";
    });
});

// ===================== PLAYER CATALOG =====================
// the bundled json is served by github pages and cached by the service worker —
// no realtime-database egress, no cold-start wait. firebase is only a fallback.
async function loadPlayersData() {
    try {
        const resp = await fetch('./cricket_atlas.json');
        if (resp.ok) return await resp.json();
        console.warn('[engine] local catalog fetch failed:', resp.status);
    } catch (e) {
        console.warn('[engine] local catalog unavailable, trying firebase:', e);
    }

    if (navigator.onLine) {
        const snap = await Promise.race([
            db.ref('players').once('value'),
            new Promise((_, rej) => setTimeout(() => rej(new Error('firebase players timed out')), 8000))
        ]);
        const val = snap && snap.val();
        if (val) return val;
    }
    throw new Error('no player catalog available');
}

let catalogDataPromise = null;
function loadCatalogData() {
    if (!catalogDataPromise) {
        catalogDataPromise = loadPlayersData().catch(err => {
            catalogDataPromise = null; // let a later attempt retry
            throw err;
        });
    }
    return catalogDataPromise;
}
function preloadCatalog() {
    loadCatalogData().catch(() => {});
}

function buildCatalog(data, metaMap) {
    const source = data && data.players ? data.players : data;
    const rawArray = Array.isArray(source) ? source : Object.values(source || {});
    return rawArray.map(p => ({
        name: (p.name || '').toLowerCase().trim(),
        unique_name: (p.unique_name || p.name || '').toLowerCase().trim(),
        full_name: (p.full_name || '').toLowerCase().trim(),
        identifier: p.identifier || null,
        meta: (p.identifier && metaMap && metaMap[p.identifier]) ? metaMap[p.identifier] : null
    })).filter(p => p.name);
}

// online play leans on the catalog for easy-mode initials
function ensurePlayersCatalog() {
    if (playersCatalog.length) return;
    loadCatalogData()
        .then(data => { if (!playersCatalog.length) playersCatalog = buildCatalog(data, {}); })
        .catch(() => {});
}

function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

function estimateEra(extract) {
    if (!extract) return null;
    const yearRegex = /\b(18\d{2}|19\d{2}|20\d{2})\b/g;
    const years = [];
    let m;
    while ((m = yearRegex.exec(extract)) !== null) years.push(parseInt(m[1]));
    if (years.length === 0) return null;

    const bornMatch = extract.match(/born\s+(\d{1,2}\s+[a-z]+\s+)?(18\d{2}|19\d{2}|20\d{2})/i);
    const birthYear = bornMatch ? parseInt(bornMatch[2]) : null;
    const careerYears = years.filter(y => y !== birthYear && y > (birthYear || 0));

    if (careerYears.length > 0) return Math.min(...careerYears);
    if (birthYear) return birthYear + 20;
    return Math.min(...years);
}

function demoMatchesCategory(demo, cat) {
    switch (cat) {
        case 'intl':     return demo.isIntl === true;
        case 'domestic': return demo.isIntl !== true;
        case 'women':    return demo.isWomen === true;
        case 'men':      return demo.isWomen !== true;
        default:         return true;
    }
}

function metaMatchesCategory(meta, cat) {
    if (!meta) return null;
    switch (cat) {
        case 'intl':     return meta.intl === true;
        case 'domestic': return meta.intl !== true;
        case 'women':    return meta.women === true;
        case 'men':      return meta.women !== true;
        default:         return true;
    }
}

// write-once per cricketer: the db rules reject overwrites, so a rejection here
// just means someone already classified this player
function cachePlayerMeta(identifier, demo, era) {
    if (!identifier || !currentUser) return;
    try {
        const payload = { intl: demo.isIntl === true, women: demo.isWomen === true };
        if (era != null) payload.era = era;
        db.ref(`player_meta/${identifier}`).set(payload).catch(() => {});
    } catch (e) {
        console.warn('[engine] player_meta cache failed:', e);
    }
}

function isFullBirthName(input, resolved) {
    if (!resolved) return true;
    const norm = s => s.normalize("NFD").replace(/[̀-ͯ]/g, "");
    const rParts = norm(resolved).trim().split(/\s+/);
    if (rParts.length < 2) return true;
    const inputTokens = norm(input).trim().split(/\s+/).filter(Boolean).map(t => t.replace(/\./g, ''));
    const resolvedGiven = rParts.slice(0, -1);
    for (const g of resolvedGiven) {
        if (g.length <= 1) continue;
        if (!inputTokens.some(t => t === g)) return false;
    }
    return true;
}

// ===================== NAME HELPERS =====================
// the chain form of a name: plain a-z, no accents, apostrophes or trailing dots.
// it decides the starting and ending letters, and it's what online moves store.
function toChainName(raw) {
    return String(raw || '')
        .normalize('NFD').replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/['’]/g, '')
        .replace(/[^a-z0-9 .-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^[^a-z]+/, '')
        .replace(/[^a-z]+$/, '');
}

function lastLetterOf(name) {
    const c = toChainName(name);
    return c ? c.slice(-1) : '';
}

// one key per real cricketer, so different spellings of the same player collide
function playerKey(name) {
    return String(name || '')
        .normalize('NFD').replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '')
        .slice(0, 60);
}

function summarize(extract) {
    return String(extract || '').split('\n')[0].slice(0, 400);
}

function badgeFor(demo) {
    return demo.isIntl ? 'intl' : (demo.isDomestic ? 'domestic' : 'cricketer');
}

// ===================== THINKING / VERIFYING LINES =====================
// cricket-flavoured "the engine is pondering" lines, cycled while the cpu
// resolves candidates (live wikipedia/cricinfo lookups take a while).
const THINKING_LINES = [
    "consulting Wisden…",
    "checking the scorecard…",
    "studying the pitch report…",
    "reviewing the replay…",
    "calling for the third umpire…",
    "marking out a run-up…",
    "setting the field…",
    "taking guard at the crease…",
    "polishing the ball…",
    "signalling to the pavilion…",
    "adjusting the sightscreen…",
    "checking Hawk-Eye…",
    "walking back to its mark…",
    "waiting on the boundary throw…",
    "having a word with the captain…"
];

let thinkingTimer = null;

function startThinking() {
    stopThinking();
    stopVerifying();
    const lines = shuffle(THINKING_LINES);
    let i = 0;
    turnIndicator.textContent = "CPU AT THE CREASE";
    turnIndicator.style.color = "var(--accent)";
    messageEl.style.color = "var(--accent)";
    messageEl.textContent = `// ${lines[0]}`;
    thinkingTimer = setInterval(() => {
        i = (i + 1) % lines.length;
        messageEl.style.color = "var(--accent)";
        messageEl.textContent = `// ${lines[i]}`;
    }, 1500);
}

function stopThinking() {
    if (thinkingTimer) { clearInterval(thinkingTimer); thinkingTimer = null; }
}

const VERIFY_LINES = [
    "checking the record books…",
    "counting the caps…",
    "cross-checking the averages…",
    "consulting the scorers…",
    "flipping through the almanack…",
    "checking the honours board…",
    "asking the boundary rider…",
    "reviewing the tape…",
    "scanning the team sheets…",
    "confirming with the pavilion…"
];

let verifyTimer = null;

function startVerifying(name) {
    stopVerifying();
    clearTimeout(messageResetTimer);
    const lines = shuffle(VERIFY_LINES);
    let i = 0;
    messageEl.style.color = "var(--accent)";
    messageEl.textContent = `// verifying '${name}' — ${lines[0]}`;
    verifyTimer = setInterval(() => {
        i = (i + 1) % lines.length;
        messageEl.style.color = "var(--accent)";
        messageEl.textContent = `// verifying '${name}' — ${lines[i]}`;
    }, 1500);
}

function stopVerifying() {
    if (verifyTimer) { clearInterval(verifyTimer); verifyTimer = null; }
}

// ===================== CPU =====================
// the cpu plays against its own shot clock. if it can't produce a valid move
// inside the budget for the current difficulty, it forfeits and you win.
const CPU_TIME_BUDGET = { easy: 50, medium: 100, hard: Infinity };
let cpuCountdownTimer = null;
// the very first cpu move after a cold boot is slow (warming up network +
// wikipedia lookups), so its shot clock is not enforced. every move after is.
let cpuClockArmed = false;

function startCpuCountdown(seconds) {
    stopCpuCountdown();
    let remaining = seconds;
    timerDisplay.textContent = remaining;
    timerDisplay.classList.remove('timer-danger');
    cpuCountdownTimer = setInterval(() => {
        remaining--;
        timerDisplay.textContent = Math.max(0, remaining);
        if (remaining <= 5) timerDisplay.classList.add('timer-danger');
        if (remaining <= 0) stopCpuCountdown();
    }, 1000);
}

function stopCpuCountdown() {
    if (cpuCountdownTimer) { clearInterval(cpuCountdownTimer); cpuCountdownTimer = null; }
    timerDisplay.classList.remove('timer-danger');
}

// resolves with { __timeout: true } if the wrapped promise doesn't settle in time
function withDeadline(promise, ms) {
    return Promise.race([
        promise,
        new Promise(resolve => setTimeout(() => resolve({ __timeout: true }), Math.max(0, ms)))
    ]);
}

async function computerTurn() {
    stopTimer();
    startThinking();
    playerInput.disabled = true; submitBtn.disabled = true;

    const budgetSecs = CPU_TIME_BUDGET[currentMode] || 50;
    const enforceClock = cpuClockArmed && Number.isFinite(budgetSecs);
    cpuClockArmed = true;
    const deadline = enforceClock ? Date.now() + budgetSecs * 1000 : Infinity;
    if (enforceClock) startCpuCountdown(budgetSecs);
    let timedOut = false;

    let pool = playersCatalog.filter(p =>
        !usedPlayers.has(p.full_name) && !usedPlayers.has(p.unique_name) &&
        (currentLetter === '' || p.name.charAt(0) === currentLetter || p.unique_name.charAt(0) === currentLetter)
    );

    if (currentCategory !== 'general') {
        const known   = pool.filter(p => metaMatchesCategory(p.meta, currentCategory) === true);
        const unknown = pool.filter(p => p.meta == null);
        pool = shuffle(known).concat(shuffle(unknown));
    } else {
        pool = shuffle(pool);
    }

    let trueFullName, extract, finalPlayName;
    let foundValid = false;
    let attempts = 0;
    const MAX_ATTEMPTS = 30;

    // cap each lookup so one slow request can't swallow the whole shot clock,
    // and verify candidates a batch at a time in parallel
    const PER_ATTEMPT_MS = 6000;
    const BATCH_SIZE = 6;

    while (pool.length > 0 && !foundValid && attempts < MAX_ATTEMPTS) {
        if (enforceClock && Date.now() >= deadline) { timedOut = true; break; }

        let perAttempt = PER_ATTEMPT_MS;
        if (enforceClock) perAttempt = Math.min(perAttempt, deadline - Date.now());

        const batch = pool.splice(0, BATCH_SIZE);
        attempts += batch.length;

        // fast=true skips the slow espncricinfo proxy fallback for the cpu
        const results = await Promise.all(batch.map(async cand => {
            const wd = await withDeadline(resolveFullName(cand.unique_name || cand.name, true), perAttempt);
            return { cand, wd };
        }));

        for (const { cand, wd } of results) {
            if (!wd || wd.__timeout || !wd.resolved) continue;
            const ex = wd.extract;

            // only play names we can actually confirm as cricketers
            if (!ex || !/cricket|batsman|bowler|wicket-keeper|all-rounder/.test(ex.toLowerCase())) continue;

            const demo = scanDemographics(ex);
            cachePlayerMeta(cand.identifier, demo, estimateEra(ex));
            cand.meta = { intl: demo.isIntl === true, women: demo.isWomen === true };
            if (currentCategory !== 'general' && !demoMatchesCategory(demo, currentCategory)) continue;

            const formats = getNameFormats(wd.resolved, wd.isUnresolved);
            const tempPlayName = (currentMode === 'medium' || currentMode === 'hard') ? formats.full : cand.name;
            if (currentLetter !== '' && toChainName(tempPlayName).charAt(0) !== currentLetter) continue;

            trueFullName = wd.resolved;
            extract = ex;
            finalPlayName = tempPlayName;
            foundValid = true;
            break;
        }
    }

    stopThinking();
    stopCpuCountdown();

    if (!foundValid) {
        turnIndicator.textContent = "VICTORY";
        turnIndicator.style.color = "var(--win)";
        const reason = timedOut
            ? `cpu ran out of time (${budgetSecs}s). you win!`
            : (currentCategory !== 'general'
                ? `cpu couldn't find a valid ${CATEGORY_LABELS[currentCategory].toLowerCase()} name. you win!`
                : "cpu exhausted options. you win!");
        setSystemMessage(reason, false);
        triggerGameOver();
        return;
    }

    usedPlayers.add(trueFullName);
    currentLetter = lastLetterOf(finalPlayName);
    statusBox.textContent = currentLetter.toUpperCase();

    renderFeedItem({ name: finalPlayName, text: extract, who: 'cpu' });
    saveOfflineState();

    playerInput.disabled = false; submitBtn.disabled = false; playerInput.focus();
    turnIndicator.textContent = "YOUR TURN";
    turnIndicator.style.color = "var(--win)";
    setSystemMessage("your turn.", false);
    startTimer();
}

// ===================== MOVE VERIFICATION (solo + online) =====================
// returns { clarify } for a no-fault re-prompt, { ok: false, reason } for a
// strike, or { ok: true, resolved, extract, demo } for a valid cricketer.
async function verifyMove(typed, ctx) {
    const mode = ctx.mode;
    const category = ctx.category;
    const isUsed = ctx.isUsed;

    let targetSearchQuery = typed;
    let matchedIdentifier = null;
    const inputParts = typed.split(/\s+/);
    const isInitialInput = inputParts.length >= 2 && inputParts[0].replace(/\./g, '').length === 1;

    if (mode === 'easy') {
        const matched = playersCatalog.filter(p => {
            const pName = p.unique_name || p.name;
            if (pName === typed || p.full_name === typed) return true;

            const catParts = pName.split(/\s+/);
            if (catParts.length >= 2 && inputParts.length >= 2) {
                const inputGiven = inputParts.slice(0, -1).join(' ').replace(/\./g, '');
                const inputSurname = inputParts[inputParts.length - 1];
                const catGiven = catParts.slice(0, -1).join(' ');
                const catSurname = catParts[catParts.length - 1];
                if (catSurname === inputSurname && catGiven.startsWith(inputGiven)) {
                    return !isUsed(pName);
                }
            }
            return false;
        });

        if (matched.length > 1) {
            const exact = matched.find(p => (p.unique_name || p.name) === typed || p.full_name === typed);
            if (exact) {
                targetSearchQuery = exact.unique_name || exact.name;
                matchedIdentifier = exact.identifier || null;
            } else {
                const surname = inputParts[inputParts.length - 1];
                return { clarify: `several players match '${typed}'. spell out the first name (e.g. a full given name + ${surname}) and play on.` };
            }
        } else if (matched.length === 1) {
            targetSearchQuery = matched[0].unique_name || matched[0].name;
            matchedIdentifier = matched[0].identifier || null;
        }
    } else if (inputParts.length < 2 || inputParts[0].length === 1) {
        return { clarify: `${mode} mode needs the full first name — spell out the given name and try again (no life lost).` };
    }

    const wikiData = await resolveFullName(targetSearchQuery, false, mode);
    const trueFullName = wikiData.resolved;
    const extract = wikiData.extract;

    if (isUsed(trueFullName)) return { ok: false, reason: `${trueFullName.toUpperCase()} already used.` };

    if (!extract || !extract.toLowerCase().includes("cricket")) {
        if (mode === 'easy' && isInitialInput) {
            return { clarify: `couldn't pin down '${typed}' from just the initial — type the full first name (e.g. the given name spelled out + ${inputParts[inputParts.length - 1]}).` };
        }
        return { ok: false, reason: `could not verify '${typed}' as a cricketer.` };
    }

    const demo = scanDemographics(extract);

    if (category !== 'general' && !demoMatchesCategory(demo, category)) {
        return { ok: false, reason: `'${typed}' doesn't qualify for the ${CATEGORY_LABELS[category].toLowerCase()} category.` };
    }
    if (mode === 'hard' && !isFullBirthName(typed, trueFullName)) {
        return { ok: false, reason: `hard mode: type the complete name — all given names spelled out.` };
    }

    if (!matchedIdentifier) {
        const found = playersCatalog.find(p =>
            (p.unique_name || p.name) === targetSearchQuery || p.name === typed);
        matchedIdentifier = found ? found.identifier : null;
    }
    cachePlayerMeta(matchedIdentifier, demo, estimateEra(extract));

    return { ok: true, resolved: trueFullName, extract, demo };
}

// ===================== INPUT =====================
bindFastTap(submitBtn, handleMoveWrapper);
playerInput.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
        playSound(clickSound);
        handleMoveWrapper();
    }
});

async function handleMoveWrapper() {
    const typed = playerInput.value.toLowerCase().replace(/\s+/g, ' ').trim();
    playerInput.value = '';
    if (!typed) return;
    const chain = toChainName(typed);

    if (isMultiplayer) return mpSubmit(typed, chain);

    if (!chain) { punishLogic(`'${typed}' isn't a name.`); return; }
    if (currentLetter !== '' && chain.charAt(0) !== currentLetter) {
        punishLogic(`must start with '${currentLetter.toUpperCase()}'.`); return;
    }

    clearInterval(turnTimer);
    playerInput.disabled = true; submitBtn.disabled = true;
    startVerifying(typed);

    const v = await verifyMove(typed, {
        mode: currentMode,
        category: currentCategory,
        isUsed: n => usedPlayers.has(n)
    });

    if (v.clarify) { askToClarify(v.clarify); return; }
    if (!v.ok) { punishLogic(v.reason); return; }

    stopVerifying();
    playSound(correctSound);
    const earnedCP = await awardCP(v.extract, v.demo);

    usedPlayers.add(v.resolved);
    currentLetter = lastLetterOf(chain);
    statusBox.textContent = currentLetter.toUpperCase();
    score++; scoreEl.textContent = score;
    renderFeedItem({ name: typed, text: v.extract, who: 'you', cp: earnedCP });
    addCareerPoints(earnedCP);

    saveOfflineState();
    setTimeout(computerTurn, 1000);
}

async function punishLogic(reason) {
    playSound(wrongSound);
    lives--;
    updateLivesDisplay();
    if (lives <= 0) {
        setSystemMessage(`${reason} out of lives.`, true);
        triggerGameOver();
    } else {
        setSystemMessage(`strike! ${reason}`, true);
        playerInput.disabled = false; submitBtn.disabled = false; playerInput.focus();
        saveOfflineState();
        startTimer();
    }
}

// non-penalizing re-prompt for under-specified input (e.g. "a sharma" matches
// several players). no life lost and the turn isn't forfeited. online, the
// shared turn clock keeps running.
function askToClarify(reason) {
    playSound(clickSound);
    setSystemMessage(reason, false);
    playerInput.disabled = false; submitBtn.disabled = false; playerInput.focus();
    if (!isMultiplayer) resumeTimer();
}

// ===================== FEED & MESSAGES =====================
function renderFeedItem({ name, text, who, cp = 0, badge = null }) {
    const div = document.createElement('div');
    const cls = who === 'you' ? 'player' : (who === 'opp' ? 'opponent' : 'cpu');
    div.className = `feed-item ${cls}`;

    let kind = badge;
    if (!kind) kind = badgeFor(scanDemographics(text));
    const badgeHtml = kind === 'intl'
        ? '<span class="badge intl">intl</span>'
        : `<span class="badge">${kind === 'domestic' ? 'domestic' : 'cricketer'}</span>`;

    const summaryText = text
        ? String(text).split('\n')[0]
        : `${String(name).toUpperCase()} is a professional cricketer recognized in the competitive sports registry.`;
    const label = who === 'you' ? 'you' : (who === 'opp' ? oppName() : 'cpu');
    const cpHtml = who === 'you' && cp > 0 ? `<div class="feed-earned-cp">+${cp} CP</div>` : `<div></div>`;

    // everything from the network or the other player is escaped before it's shown
    div.innerHTML =
        `<div class="feed-header"><div class="feed-meta"><span>${escapeHtml(label)}</span>${cpHtml}</div>` +
        `<div class="feed-name">${escapeHtml(String(name).toUpperCase())}</div></div>` +
        `<div class="feed-details"><div class="player-badges">${badgeHtml}</div>` +
        `<div class="player-summary">${escapeHtml(summaryText)}</div></div>`;
    chainList.prepend(div);
    while (chainList.children.length > 2) chainList.removeChild(chainList.lastChild);
}

function setSystemMessage(msg, isError = true) {
    stopVerifying();
    clearTimeout(messageResetTimer);
    messageEl.style.color = isError ? "var(--loss)" : "var(--accent)";
    messageEl.textContent = `// ${msg}`;
    messageResetTimer = setTimeout(() => {
        if (!isMultiplayer && lives <= 0) return;
        if (isMultiplayer && mp.finished) return;
        messageEl.style.color = "var(--text-dim)";
        messageEl.textContent = playerInput.disabled === false ? "awaiting input..." : "system ready...";
    }, 4000);
}

function getLastLetterOfSurname(name) {
    return lastLetterOf(name);
}

function scanDemographics(extract) {
    if (!extract) return { isIntl: false, isWomen: false, isMen: false, isDomestic: false };
    const l = extract.toLowerCase();

    // phrase-based and word-bounded to avoid false positives like "represented
    // Assam" / "Ranji squad" (domestic) and "Odisha" (which contains "odi")
    const isIntl =
        l.includes('international') ||
        l.includes('test match') ||
        l.includes('test cricketer') ||
        l.includes('test debut') ||
        l.includes('one day international') ||
        l.includes('twenty20 international') ||
        l.includes('national cricket team') ||
        l.includes('national team') ||
        l.includes('world cup') ||
        l.includes('champions trophy') ||
        l.includes('asia cup') ||
        l.includes('icc ') ||
        /\bodis?\b/.test(l) ||
        /\bt20is?\b/.test(l) ||
        /\btests?\b/.test(l);

    const domesticPhrases = ['first-class', 'list a', 'ranji', 'vijay hazare',
        'syed mushtaq ali', 'duleep', 'deodhar', 'county championship',
        'sheffield shield', 'plunket shield', 'domestic cricket', 'big bash', 'super smash'];
    const isDomestic = !isIntl && domesticPhrases.some(p => l.includes(p));

    const isWomen = /\b(she|her)\b/i.test(l) || l.includes("women's") || l.includes("women’s");
    const isMen = /\b(he|his)\b/i.test(l) || l.includes("men's");

    return { isIntl, isWomen, isMen, isDomestic };
}

function getNameFormats(trueFullName, isUnresolvedAbbrev = false) {
    const parts = trueFullName.trim().split(/\s+/);
    if (parts.length < 2) return { full: trueFullName.toLowerCase(), initials: trueFullName.toLowerCase(), givenNames: [trueFullName.toLowerCase()], isMulti: false };

    let sIdx = parts.length - 1;
    if (parts.length >= 3 && ['de', 'van', 'le', 'du', 'von', 'mac', 'mc', 'da', 'di'].includes(parts[parts.length - 2].toLowerCase())) sIdx = parts.length - 2;
    if (parts.length >= 4 && parts[parts.length - 3].toLowerCase() === 'van' && ['der', 'den'].includes(parts[parts.length - 2].toLowerCase())) sIdx = parts.length - 3;

    const surname = parts.slice(sIdx).join(' ').toLowerCase();
    const rawGiven = parts.slice(0, sIdx).map(n => n.toLowerCase());
    const givenNames = [];

    rawGiven.forEach(n => {
        if (isUnresolvedAbbrev && n.length <= 3 && !/[aeiouy]/.test(n)) {
            givenNames.push(...n.split(''));
        } else {
            givenNames.push(n);
        }
    });

    const full = `${givenNames.join(' ')} ${surname}`;
    const initials = `${givenNames.map(n => n[0]).join('')} ${surname}`;

    return { full, initials, givenNames, isMulti: givenNames.length > 1 };
}

// ===================== EXIT GAME =====================
const topExitBtn = document.getElementById('exit-game-btn');
const exitConfirmModal = document.getElementById('exit-confirm-modal');
const exitNoBtn = document.getElementById('exit-no-btn');
const exitYesBtn = document.getElementById('exit-yes-btn');

function performOfflineExit() {
    localStorage.removeItem('atlas_offline_save');
    returnToMainMenu();
}

if (topExitBtn) {
    topExitBtn.addEventListener('click', () => {
        playSound(clickSound);
        if (isMultiplayer) {
            const g = mp.state;
            if (g && !mp.finished && (g.status === 'playing' || g.status === 'revive')) {
                leaveConfirmModal.classList.remove('hide-element');
                return;
            }
            returnToMainMenu();
            return;
        }
        // offline: if a game is still in progress, confirm before discarding it
        const gameInProgress = gameOverPanel && gameOverPanel.classList.contains('hide-element') && lives > 0;
        if (gameInProgress && exitConfirmModal) {
            exitConfirmModal.classList.remove('hide-element');
        } else {
            performOfflineExit();
        }
    });
}

if (exitNoBtn) exitNoBtn.addEventListener('click', () => {
    playSound(clickSound);
    if (exitConfirmModal) exitConfirmModal.classList.add('hide-element');
});
if (exitYesBtn) exitYesBtn.addEventListener('click', () => {
    playSound(clickSound);
    if (exitConfirmModal) exitConfirmModal.classList.add('hide-element');
    performOfflineExit();
});
if (exitConfirmModal) exitConfirmModal.addEventListener('click', (e) => {
    if (e.target === exitConfirmModal) exitConfirmModal.classList.add('hide-element');
});

// ===================== NAME LOOKUP =====================
async function resolveFullName(queryName, fast = false, mode = currentMode) {
    const fetchWiki = async (q) => (await fetch(`https://en.wikipedia.org/w/api.php?action=query&origin=*&format=json&generator=search&gsrsearch=${q}&gsrlimit=10&prop=extracts&exintro=1&explaintext=1`)).json();

    const queryNameLower = queryName.trim().toLowerCase();
    const queryParts = queryNameLower.split(/\s+/);
    const querySurname = queryParts[queryParts.length - 1];
    const queryGiven = queryParts.slice(0, -1).join(' ').replace(/\./g, '');

    try {
        let searchString1 = `intitle:"${queryName}" cricketer`;
        let searchString2 = `${queryName} cricketer`;

        if (mode === 'easy' && queryParts.length >= 2 && queryGiven.length <= 2) {
            searchString1 = `intitle:"${querySurname}" cricketer`;
            searchString2 = `${querySurname} cricketer`;
        }

        let data = await fetchWiki(encodeURIComponent(searchString1));
        let pages = data.query && data.query.pages ? Object.values(data.query.pages) : [];
        if (pages.length === 0) {
            data = await fetchWiki(encodeURIComponent(searchString2));
            pages = data.query && data.query.pages ? Object.values(data.query.pages) : [];
        }

        // Object.values orders by pageid, not search relevance — restore the
        // generator's ranking so the most prominent cricketer is considered first
        pages.sort((a, b) => (a.index || 0) - (b.index || 0));

        // strips accents AND punctuation so "d'arcy" matches "darcy" etc.
        const normName = s => (s || '').normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/['’.\-]/g, "").toLowerCase();
        // collapses a whole name to bare alphanumerics ("Naveen-ul-Haq" == "naveen ul haq")
        const normFull = s => (s || '').normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
        const queryFull = normFull(queryName);

        for (const pageData of pages) {
            const titleLower = pageData.title.toLowerCase();
            if (titleLower.includes("(disambiguation)") || titleLower.includes("(name)") || titleLower.includes("(surname)")) continue;

            const extract = pageData.extract || "";
            const extractLower = extract.toLowerCase();

            // skip disambiguation and name/surname articles, even when their
            // "Notable people" list mentions cricket
            if (extractLower.includes("may refer to") ||
                extractLower.includes("is a disambiguation page") ||
                /\bis a[n]? [\w\s'-]*?(given name|surname|family name|unisex name)\b/.test(extractLower) ||
                extractLower.includes("people with the surname") ||
                extractLower.includes("people with this name") ||
                extractLower.includes("people with the name")) continue;

            const hasCricketKeywords = extractLower.includes("cricket") || extractLower.includes("batsman") || extractLower.includes("bowler") || extractLower.includes("wicket-keeper") || extractLower.includes("all-rounder");
            if (!hasCricketKeywords) continue;

            const title = pageData.title.replace(/\s*\(.*\)/, '').trim().toLowerCase();
            const titleParts = title.split(/\s+/);
            const titleSurname = titleParts[titleParts.length - 1];
            const titleGiven = titleParts.slice(0, -1).join(' ');

            const normTitleSurname = normName(titleSurname);
            const normQuerySurname = normName(querySurname);
            const normTitleGiven = normName(titleGiven);
            const normQueryGiven = normName(queryGiven);
            const titleFull = normFull(title);

            // (a) full-name match ignoring spaces/hyphens
            const fullMatch = titleFull === queryFull || (queryFull.length >= 8 && titleFull.startsWith(queryFull));
            // (b) surname + given-initial match (needs a non-empty given name)
            const surnameGivenMatch = normTitleSurname === normQuerySurname && normTitleGiven !== '' &&
                (normTitleGiven.startsWith(normQueryGiven) || normQueryGiven.startsWith(normTitleGiven));

            if (fullMatch || surnameGivenMatch) {
                const match = extract.split(/[.!?]/)[0].match(/^([^\(\,]+)(?:\(|\,)/);
                return { resolved: match ? match[1].trim().toLowerCase() : title, extract: extract, isUnresolved: false };
            }
        }

        // the espncricinfo proxy (via allorigins) is slow and can hang; skip it
        // in fast mode so the cpu's per-attempt budget isn't wasted on it
        if (!fast) try {
            const ciSearchUrl = `https://search.espncricinfo.com/ci/content/site/search.html?search=${encodeURIComponent(queryName)}&type=player`;
            const proxyUrl = `https://api.allorigins.win/get?url=${encodeURIComponent(ciSearchUrl)}`;

            const ciController = new AbortController();
            const ciTimer = setTimeout(() => ciController.abort(), 5000);
            let ciResponse;
            try {
                ciResponse = await fetch(proxyUrl, { signal: ciController.signal });
            } finally {
                clearTimeout(ciTimer);
            }
            if (ciResponse.ok) {
                const ciData = await ciResponse.json();
                const htmlText = ciData.contents.toLowerCase();

                if (htmlText.includes("player-style") || htmlText.includes("class=\"player-name\"")) {
                    console.log(`[engine] ${queryName} verified via espncricinfo fallback.`);
                    const syntheticExtract = `${queryName} is a verified cricketer verified via the espncricinfo database fallback.`;
                    return { resolved: queryNameLower, extract: syntheticExtract, isUnresolved: false };
                }
            }
        } catch (ciErr) {
            console.warn("[engine] cricinfo fallback ping failed:", ciErr);
        }

    } catch (e) {
        console.error("[engine] wiki fetch error:", e);
    }

    return { resolved: queryNameLower, extract: null, isUnresolved: true };
}

// =====================================================================
// ===================== ONLINE PLAY ===================================
// =====================================================================
// Match flow, as written to games/{id}:
//   waiting  — p1 created it and is in the lobby
//   playing  — p2 joined; p1 moves first
//   revive   — the player whose turn it is hit 0 lives and may watch an ad
//   finished — someone conceded, ran out, or was idle past CLAIM_AFTER_MS
//
// Every client writes only its own moves, strikes and timeouts. If the other
// player goes quiet, CLAIM_AFTER_MS after their turn began you may take a life
// and the turn from them; the rules check the clock on the server.

function oppName() {
    const g = mp.state;
    return (g && mp.opp && g[mp.opp] && g[mp.opp].name) || 'opponent';
}

// ---------- lobby ui ----------
function resetLobbyUi() {
    lobbyBusy = false;
    findMatchBtn.disabled = false;
    findMatchBtn.textContent = 'Find match';
    btnCreatePrivate.disabled = false;
    btnCreatePrivate.textContent = 'Create private room';
    btnJoinPrivate.disabled = false;
    privateCodeDisplay.classList.add('hide-element');
    privateCodeDisplay.textContent = '';
    lobbyStatus.textContent = '';
    updatePrivateDesc();
}

function updatePrivateDesc() {
    if (!privateDesc) return;
    const mode = difficultyDesc[currentMode] ? currentMode : 'easy';
    const cat = CATEGORY_LABELS[currentCategory] || 'General';
    privateDesc.textContent = `Plays your Settings: ${mode.charAt(0).toUpperCase() + mode.slice(1)} · ${cat}. No CP — just bragging rights.`;
}

function newGamePayload(isRanked, mode, category) {
    return {
        createdAt: TS,
        isRanked,
        mode,
        category,
        status: 'waiting',
        p1: { uid: currentUser.uid, name: myFirstName(), lives: 3, revives: 0 },
        moveCount: 0
    };
}

function indexMyGame(gameId, on) {
    if (!currentUser) return;
    const ref = db.ref(`users/${currentUser.uid}/games/${gameId}`);
    (on ? ref.set(true) : ref.remove()).catch(() => {});
}

// ---------- ranked matchmaking ----------
findMatchBtn.addEventListener('click', async () => {
    playSound(clickSound);
    if (hosting && hosting.kind === 'ranked') {
        await cancelHosting('concede');
        resetLobbyUi();
        lobbyStatus.textContent = 'search cancelled.';
        return;
    }
    if (lobbyBusy || hosting) return;
    startRankedSearch();
});

async function startRankedSearch() {
    lobbyBusy = true;
    btnCreatePrivate.disabled = true;
    btnJoinPrivate.disabled = true;
    findMatchBtn.disabled = true;
    findMatchBtn.textContent = 'Searching…';
    lobbyStatus.textContent = 'looking for an opponent…';
    try {
        await findRankedMatch(3);
    } catch (e) {
        console.warn('[online] matchmaking failed:', e);
        await cancelHosting('concede');
        resetLobbyUi();
        lobbyStatus.textContent = "couldn't reach the matchmaker — check your connection and try again.";
    } finally {
        lobbyBusy = false;
    }
}

// either claims the waiting host's match (returns its id) or posts ours (returns null)
async function pairOrPost(myGameId) {
    let claimed = null;
    const result = await db.ref('ranked_lobby').transaction(cur => {
        claimed = null;
        if (cur && cur.gameId && cur.hostUid !== currentUser.uid &&
            serverNow() - (cur.createdAt || 0) < LOBBY_TTL_MS) {
            claimed = cur.gameId;
            return null;
        }
        return { gameId: myGameId, hostUid: currentUser.uid, createdAt: TS };
    });
    if (!result.committed) throw new Error('lobby transaction aborted');
    return claimed;
}

async function findRankedMatch(triesLeft) {
    // create our match first, so whoever finds us in the lobby can join at once
    const myRef = db.ref('games').push();
    await myRef.set(newGamePayload(true, 'easy', 'general'));
    indexMyGame(myRef.key, true);

    const claimed = await pairOrPost(myRef.key);
    if (claimed) {
        await myRef.remove().catch(() => {});
        indexMyGame(myRef.key, false);
        if (await joinGame(claimed)) return;
        if (triesLeft > 1) return findRankedMatch(triesLeft - 1);
        throw new Error('no joinable opponent');
    }
    hostAndWait(myRef, 'ranked', null);
}

// a waiting host re-posts itself so the lobby entry never goes stale — and if
// another host is waiting too, joins them instead
async function refreshLobbyEntry() {
    const h = hosting;
    if (!h || h.kind !== 'ranked' || h.refreshing) return;
    h.refreshing = true;
    try {
        const claimed = await pairOrPost(h.gameId);
        if (claimed && hosting === h) {
            const outcome = await cancelHosting('play');
            if (outcome === 'cancelled' && !(await joinGame(claimed))) {
                resetLobbyUi();
                startRankedSearch();
            }
        }
    } catch (e) {
        console.warn('[online] lobby refresh failed:', e);
    } finally {
        h.refreshing = false;
    }
}

function clearMyLobbyEntry(gameId) {
    db.ref('ranked_lobby').transaction(cur => (cur && cur.gameId === gameId) ? null : undefined)
        .catch(() => {});
}

// ---------- private rooms ----------
btnCreatePrivate.addEventListener('click', async () => {
    playSound(clickSound);
    if (hosting && hosting.kind === 'private') {
        await cancelHosting('concede');
        resetLobbyUi();
        lobbyStatus.textContent = 'room closed.';
        return;
    }
    if (lobbyBusy || hosting) return;
    createPrivateRoom();
});

async function createPrivateRoom() {
    lobbyBusy = true;
    findMatchBtn.disabled = true;
    btnCreatePrivate.disabled = true;
    btnJoinPrivate.disabled = true;
    lobbyStatus.textContent = 'creating a room…';
    try {
        const mode = difficultyDesc[currentMode] ? currentMode : 'easy';
        const cat = isModeUnlocked(currentCategory, totalUserCP) && categoryDesc[currentCategory] ? currentCategory : 'general';
        const ref = db.ref('games').push();
        await ref.set(newGamePayload(false, mode, cat));
        indexMyGame(ref.key, true);

        let code = null;
        for (let i = 0; i < 8 && !code; i++) {
            const c = String(Math.floor(1000 + Math.random() * 9000));
            const r = await db.ref(`rooms/${c}`).transaction(cur => {
                if (cur && serverNow() - (cur.createdAt || 0) < ROOM_TTL_MS) return; // taken
                return { gameId: ref.key, hostUid: currentUser.uid, createdAt: TS };
            });
            if (r.committed) code = c;
        }
        if (!code) {
            await ref.remove().catch(() => {});
            indexMyGame(ref.key, false);
            throw new Error('no free room code');
        }
        hostAndWait(ref, 'private', code);
    } catch (e) {
        console.warn('[online] room creation failed:', e);
        resetLobbyUi();
        lobbyStatus.textContent = "couldn't create a room — try again.";
    } finally {
        lobbyBusy = false;
    }
}

btnJoinPrivate.addEventListener('click', async () => {
    playSound(clickSound);
    const code = privateCodeInput.value.trim();
    if (!/^\d{4}$/.test(code)) { lobbyStatus.textContent = 'enter the 4-digit code.'; return; }
    if (hosting) { lobbyStatus.textContent = 'cancel your own search or room first.'; return; }
    if (lobbyBusy) return;

    lobbyBusy = true;
    btnJoinPrivate.disabled = true;
    lobbyStatus.textContent = `looking for room ${code}…`;
    try {
        const snap = await db.ref(`rooms/${code}`).once('value');
        const room = snap.val();
        if (!room || serverNow() - (room.createdAt || 0) > ROOM_TTL_MS) throw new Error('no room');
        if (room.hostUid === currentUser.uid) {
            lobbyStatus.textContent = "that's your own room — send the code to a friend.";
            return;
        }
        if (!(await joinGame(room.gameId))) throw new Error('room full');
        privateCodeInput.value = '';
    } catch (e) {
        lobbyStatus.textContent = 'room not found, expired, or already full.';
    } finally {
        lobbyBusy = false;
        btnJoinPrivate.disabled = false;
    }
});

// ---------- hosting ----------
function hostAndWait(ref, kind, code) {
    const gameId = ref.key;
    const h = { gameId, ref, kind, code, refreshTimer: null, onValue: null, refreshing: false };
    hosting = h;

    // if we vanish while still waiting, don't leave a dead match behind
    ref.onDisconnect().remove();
    if (code) db.ref(`rooms/${code}`).onDisconnect().remove();

    if (kind === 'ranked') {
        findMatchBtn.textContent = 'Cancel search';
        findMatchBtn.disabled = false;
        lobbyStatus.textContent = 'waiting for an opponent…';
        h.refreshTimer = setInterval(refreshLobbyEntry, LOBBY_REFRESH_MS);
    } else {
        btnCreatePrivate.textContent = 'Cancel room';
        btnCreatePrivate.disabled = false;
        findMatchBtn.disabled = true;
        privateCodeDisplay.classList.remove('hide-element');
        privateCodeDisplay.innerHTML = `room code: <span>${code}</span>`;
        lobbyStatus.textContent = 'send the code to your friend…';
    }

    h.onValue = ref.on('value', snap => {
        const g = snap.val();
        if (!g || g.status !== 'playing' || hosting !== h) return;
        releaseHosting(h);
        startMatch(gameId);
    }, err => console.warn('[online] host listener closed:', err));
}

// stop waiting but keep the match itself (it just started)
function releaseHosting(h) {
    if (hosting === h) hosting = null;
    clearInterval(h.refreshTimer);
    if (h.onValue) h.ref.off('value', h.onValue);
    h.ref.onDisconnect().cancel();
    if (h.code) {
        db.ref(`rooms/${h.code}`).onDisconnect().cancel();
        db.ref(`rooms/${h.code}`).remove().catch(() => {});
    }
    if (h.kind === 'ranked') clearMyLobbyEntry(h.gameId);
}

// stop waiting and delete our match. if someone joined at the last moment the
// delete is refused: onJoined 'concede' hands them the win, 'play' starts it.
// resolves 'cancelled', 'conceded', or 'playing'.
async function cancelHosting(onJoined = 'concede') {
    const h = hosting;
    if (!h) return 'cancelled';
    releaseHosting(h);
    try {
        await h.ref.remove();
        indexMyGame(h.gameId, false);
        return 'cancelled';
    } catch (e) {
        const snap = await h.ref.once('value').catch(() => null);
        const g = snap && snap.val();
        if (g && g.status === 'playing' && g.p2) {
            if (onJoined === 'play') { startMatch(h.gameId); return 'playing'; }
            await h.ref.update({ status: 'finished', winner: g.p2.uid, endReason: 'forfeit' }).catch(() => {});
            return 'conceded';
        }
        return 'cancelled';
    }
}

// ---------- joining ----------
async function joinGame(gameId) {
    const ref = db.ref(`games/${gameId}`);
    try {
        const snap = await ref.once('value');
        const g = snap.val();
        if (!g || g.status !== 'waiting' || g.p2 || !g.p1 || g.p1.uid === currentUser.uid) return false;
        await ref.update({
            p2: { uid: currentUser.uid, name: myFirstName(), lives: 3, revives: 0 },
            status: 'playing',
            turn: g.p1.uid,
            turnStartedAt: TS
        });
        indexMyGame(gameId, true);
        startMatch(gameId);
        return true;
    } catch (e) {
        console.warn('[online] join failed:', e);
        return false;
    }
}

// ---------- the match ----------
function startMatch(gameId) {
    detachMatch();
    Object.assign(mp, blankMatch());
    isMultiplayer = true;
    mp.gameId = gameId;
    mp.ref = db.ref(`games/${gameId}`);

    lobbyView.style.display = 'none';
    welcomeView.style.display = 'none';
    gameView.style.display = 'flex';
    chainList.innerHTML = '';
    playInputGroup.classList.remove('hide-element');
    gameOverPanel.classList.add('hide-element');
    reviveContainer.classList.add('hide-element');
    btnReturnMain.classList.remove('hide-element');
    playerInput.value = '';
    playerInput.disabled = true; submitBtn.disabled = true;
    opponentLivesEl.classList.remove('hide-element');
    opponentNameEl.textContent = 'opponent';
    statusBox.style.color = '';
    statusBox.textContent = '…';
    turnIndicator.textContent = 'CONNECTING';
    turnIndicator.style.color = 'var(--text)';
    scoreEl.textContent = '0';
    resetLobbyUi();
    ensurePlayersCatalog();

    mp.onValue = mp.ref.on('value', snap => renderMatch(snap.val()), err => {
        console.warn('[online] match listener closed:', err);
        if (!mp.finished) setSystemMessage('lost the match connection.', true);
    });
}

function detachMatch() {
    if (mp.ref && mp.onValue) mp.ref.off('value', mp.onValue);
    stopMpClock();
}

// leave everything online behind without conceding anything (used when going
// back to the menu, signing out, or deleting the account)
function leaveOnlineQuietly() {
    if (hosting) cancelHosting('concede');
    detachMatch();
    Object.assign(mp, blankMatch());
    btnReturnMain.classList.remove('hide-element');
    opponentLivesEl.classList.add('hide-element');
}

function renderMatch(g) {
    if (!currentUser) return;
    if (!g) {
        if (!mp.finished) setSystemMessage('this match is no longer available.', true);
        return;
    }
    mp.state = g;
    mp.me = g.p1 && g.p1.uid === currentUser.uid ? 'p1' : 'p2';
    mp.opp = mp.me === 'p1' ? 'p2' : 'p1';
    const me = g[mp.me] || {};
    const opp = g[mp.opp] || {};

    opponentNameEl.textContent = opp.name || 'opponent';
    yourLivesEl.textContent = hearts(me.lives);
    opponentLivesEl.textContent = hearts(opp.lives);
    scoreEl.textContent = g.moveCount || 0;
    currentLetter = g.letter || '';
    if (g.status !== 'finished') {
        statusBox.style.color = '';
        statusBox.textContent = currentLetter ? currentLetter.toUpperCase() : 'ANY';
    }

    renderNewMoves(g);
    showOpponentEvent(g);

    if (g.status === 'finished') return showMatchResult(g);
    if (g.status === 'revive') return showReviveState(g);
    if (g.status === 'playing') return showTurnState(g);
}

function renderNewMoves(g) {
    const count = g.moveCount || 0;
    const all = Object.values(g.moves || {}).sort((a, b) => a.n - b.n);

    // a move we showed optimistically was rejected: rebuild the feed
    if (count < mp.rendered) {
        chainList.innerHTML = '';
        mp.rendered = 0;
    }
    if (count <= mp.rendered) return;

    all.filter(m => m.n >= mp.rendered).slice(-2).forEach(m => {
        const mine = m.uid === currentUser.uid;
        renderFeedItem({ name: m.name, text: m.summary, who: mine ? 'you' : 'opp', cp: mine ? (m.cp || 0) : 0, badge: m.badge });
    });
    mp.rendered = count;
}

function showOpponentEvent(g) {
    const ev = g.lastEvent;
    if (!ev || !ev.at || ev.at <= mp.seenEventAt) return;
    mp.seenEventAt = ev.at;
    if (ev.by === currentUser.uid) return; // we already showed our own
    setSystemMessage(`${oppName()}: ${ev.text}`, false);
}

// ---------- the shared clock ----------
// counts down to `deadline` (server time). onExpire fires once at the deadline;
// onClaim fires once a second after claimAt, the earliest the rules allow a claim.
function runMpClock(deadline, onExpire, claimAt, onClaim) {
    stopMpClock();
    let expired = false;
    let claimed = false;
    const tick = () => {
        const now = serverNow();
        const secs = Math.max(0, Math.ceil((deadline - now) / 1000));
        timerDisplay.textContent = secs;
        timerDisplay.classList.toggle('timer-danger', secs <= 10);
        if (!expired && now >= deadline) { expired = true; if (onExpire) onExpire(); }
        if (onClaim && !claimed && now >= claimAt + 1000) { claimed = true; onClaim(); }
    };
    tick();
    mp.clockTimer = setInterval(tick, 500);
}

function stopMpClock() {
    if (mp.clockTimer) { clearInterval(mp.clockTimer); mp.clockTimer = null; }
    timerDisplay.textContent = '--';
    timerDisplay.classList.remove('timer-danger');
}

function showTurnState(g) {
    gameOverPanel.classList.add('hide-element');
    reviveContainer.classList.add('hide-element');
    playInputGroup.classList.remove('hide-element');

    const key = `${g.turn}|${g.turnStartedAt}|playing`;
    if (key === mp.clockKey) return;
    mp.clockKey = key;
    mp.submitting = false;

    if (g.turn === currentUser.uid) {
        turnIndicator.textContent = 'YOUR TURN';
        turnIndicator.style.color = 'var(--win)';
        playerInput.disabled = false; submitBtn.disabled = false; playerInput.focus();
        runMpClock(g.turnStartedAt + TURN_MS, () => {
            // if a name is mid-verification, mpSubmit settles the timeout afterwards
            if (!mp.submitting) mpReportOwnTimeout();
        });
    } else {
        stopVerifying();
        turnIndicator.textContent = `${oppName().toUpperCase()}'S TURN`;
        turnIndicator.style.color = 'var(--loss)';
        playerInput.disabled = true; submitBtn.disabled = true;
        runMpClock(g.turnStartedAt + TURN_MS,
            () => setSystemMessage(`${oppName()} is out of time…`, false),
            g.turnStartedAt + CLAIM_AFTER_MS,
            mpClaimTimeout);
    }
}

function showReviveState(g) {
    const key = `${g.turn}|${g.turnStartedAt}|revive`;
    if (key === mp.clockKey) return;
    mp.clockKey = key;
    mp.submitting = false;
    stopVerifying();
    playerInput.disabled = true; submitBtn.disabled = true;

    if (g.turn === currentUser.uid) {
        const left = MAX_REWARDS - ((g[mp.me] && g[mp.me].revives) || 0);
        turnIndicator.textContent = 'OUT OF LIVES';
        turnIndicator.style.color = 'var(--loss)';
        playInputGroup.classList.add('hide-element');
        gameOverPanel.classList.remove('hide-element');
        btnReturnMain.classList.add('hide-element'); // decide first: revive or accept defeat
        reviveContainer.classList.remove('hide-element');
        revivesLeftEl.textContent = left;
        runMpClock(g.turnStartedAt + CLAIM_AFTER_MS, null);
    } else {
        turnIndicator.textContent = `${oppName().toUpperCase()} IS OUT`;
        turnIndicator.style.color = 'var(--accent)';
        setSystemMessage(`${oppName()} is out of lives — waiting to see if they revive…`, false);
        runMpClock(g.turnStartedAt + CLAIM_AFTER_MS, null, g.turnStartedAt + CLAIM_AFTER_MS, mpClaimAbandon);
    }
}

function showMatchResult(g) {
    if (mp.finished) return;
    mp.finished = true;
    stopMpClock();
    stopVerifying();
    playerInput.disabled = true; submitBtn.disabled = true;
    playInputGroup.classList.add('hide-element');
    gameOverPanel.classList.remove('hide-element');
    reviveContainer.classList.add('hide-element');
    btnReturnMain.classList.remove('hide-element');
    leaveConfirmModal.classList.add('hide-element');

    const won = g.winner === currentUser.uid;
    const opp = oppName();
    turnIndicator.textContent = won ? 'VICTORY' : 'DEFEAT';
    turnIndicator.style.color = won ? 'var(--win)' : 'var(--loss)';
    statusBox.textContent = won ? 'WIN' : 'LOSE';
    statusBox.style.color = won ? 'var(--win)' : 'var(--loss)';

    const reasons = {
        lives:   won ? `${opp} ran out of lives. you win!` : 'out of lives — match over.',
        forfeit: won ? `${opp} left the match. you win!` : 'you left the match.',
        timeout: won ? `${opp} stopped responding. you win!` : 'you ran out of time.',
        abandon: won ? `${opp} didn't come back. you win!` : 'you ran out of time to revive.'
    };
    playSound(won ? correctSound : wrongSound);
    setSystemMessage(reasons[g.endReason] || (won ? 'you win!' : 'match over.'), !won);
}

// ---------- your turn ----------
async function mpSubmit(typed, chain) {
    const g = mp.state;
    if (!g || g.status !== 'playing' || g.turn !== currentUser.uid || mp.submitting) return;
    if (!chain || chain.length < 2) return mpStrike(`'${typed}' isn't a name.`);

    const letter = g.letter || '';
    if (letter && chain.charAt(0) !== letter) return mpStrike(`must start with '${letter.toUpperCase()}'.`);

    mp.submitting = true;
    const turnKey = mp.clockKey;
    playerInput.disabled = true; submitBtn.disabled = true;
    startVerifying(typed);

    let v;
    try {
        v = await verifyMove(typed, {
            mode: g.mode,
            category: g.category,
            isUsed: n => { const s = mp.state; return !!(s && s.moves && s.moves[playerKey(n)]); }
        });
    } catch (e) {
        v = { ok: false, reason: `could not verify '${typed}' as a cricketer.` };
    }

    // the match may have moved on while we were checking (a claimed timeout)
    const s = mp.state;
    if (mp.clockKey !== turnKey || !s || s.turn !== currentUser.uid || s.status !== 'playing') {
        stopVerifying();
        mp.submitting = false;
        return;
    }

    if (v.clarify) {
        mp.submitting = false;
        if (serverNow() >= s.turnStartedAt + TURN_MS) return mpReportOwnTimeout();
        askToClarify(v.clarify);
        return;
    }
    if (!v.ok) {
        mp.submitting = false;
        return mpStrike(v.reason);
    }
    await mpCommitMove(chain, v);
}

async function mpCommitMove(chain, v) {
    const g = mp.state;
    const key = playerKey(v.resolved).length >= 2 ? playerKey(v.resolved) : playerKey(chain);
    const cp = g.isRanked ? await awardCP(v.extract, v.demo) : 0;
    const n = g.moveCount || 0;

    const updates = {};
    updates[`moves/${key}`] = {
        uid: currentUser.uid,
        name: chain,
        n,
        at: TS,
        summary: summarize(v.extract),
        badge: badgeFor(v.demo),
        cp
    };
    updates.lastKey = key;
    updates.moveCount = n + 1;
    updates.letter = lastLetterOf(chain);
    updates.turn = g[mp.opp].uid;
    updates.turnStartedAt = TS;

    try {
        await mp.ref.update(updates);
        stopVerifying();
        playSound(correctSound);
        if (cp > 0) addCareerPoints(cp);
        setSystemMessage(cp > 0 ? `+${cp} CP. ${oppName()}'s turn.` : `${oppName()}'s turn.`, false);
    } catch (e) {
        console.warn('[online] move rejected:', e);
        mp.submitting = false;
        stopVerifying();
        setSystemMessage("that move didn't land — the match had already moved on.", true);
        const s = mp.state;
        if (s && s.status === 'playing' && s.turn === currentUser.uid) {
            playerInput.disabled = false; submitBtn.disabled = false; playerInput.focus();
        }
    }
}

// one life off for a bad name; you keep the turn with a fresh clock (as in solo)
async function mpStrike(reason) {
    const g = mp.state;
    if (!g || g.turn !== currentUser.uid || g.status !== 'playing') return;
    playSound(wrongSound);
    stopVerifying();

    const me = g[mp.me];
    const left = (me.lives || 0) - 1;
    const updates = {};
    updates[`${mp.me}/lives`] = left;
    updates.turnStartedAt = TS;
    updates.lastEvent = { by: currentUser.uid, text: `strike — ${reason}`.slice(0, 160), at: TS };
    if (left <= 0) {
        if ((me.revives || 0) < MAX_REWARDS) updates.status = 'revive';
        else Object.assign(updates, { status: 'finished', winner: g[mp.opp].uid, endReason: 'lives' });
    }

    setSystemMessage(left > 0 ? `strike! ${reason}` : `${reason} out of lives.`, true);
    try {
        await mp.ref.update(updates);
    } catch (e) {
        console.warn('[online] strike not recorded:', e);
        const s = mp.state;
        if (s && s.status === 'playing' && s.turn === currentUser.uid) {
            playerInput.disabled = false; submitBtn.disabled = false;
        }
    }
    mp.submitting = false;
}

// one life off and the turn passes (unless that was your last life)
async function mpReportOwnTimeout() {
    const g = mp.state;
    if (!g || g.turn !== currentUser.uid || g.status !== 'playing' || mp.reporting) return;
    mp.reporting = true;
    playSound(wrongSound);
    stopVerifying();
    playerInput.disabled = true; submitBtn.disabled = true;

    const me = g[mp.me];
    const left = (me.lives || 0) - 1;
    const updates = {};
    updates[`${mp.me}/lives`] = left;
    updates.turnStartedAt = TS;
    updates.lastEvent = { by: currentUser.uid, text: 'ran out of time', at: TS };
    if (left <= 0) {
        if ((me.revives || 0) < MAX_REWARDS) updates.status = 'revive';
        else Object.assign(updates, { status: 'finished', winner: g[mp.opp].uid, endReason: 'lives' });
    } else {
        updates.turn = g[mp.opp].uid;
    }

    setSystemMessage(left > 0 ? `time's up! lost a life and your turn.` : `time's up! out of lives.`, true);
    try { await mp.ref.update(updates); }
    catch (e) { console.warn('[online] timeout not recorded:', e); }
    finally { mp.reporting = false; }
}

// ---------- the other player went quiet ----------
function retryIfUnchanged(stateAtCall, fn) {
    setTimeout(() => { if (mp.state === stateAtCall && !mp.finished) fn(); }, 3000);
}

async function mpClaimTimeout() {
    const g = mp.state;
    if (!g || mp.finished || g.status !== 'playing' || g.turn === currentUser.uid) return;
    const opp = g[mp.opp];
    const left = (opp.lives || 0) - 1;
    const updates = {};
    updates[`${mp.opp}/lives`] = Math.max(0, left);
    updates.turn = currentUser.uid;
    updates.turnStartedAt = TS;
    updates.lastEvent = { by: currentUser.uid, text: 'took the turn — you ran out of time', at: TS };
    if (left <= 0) Object.assign(updates, { status: 'finished', winner: currentUser.uid, endReason: 'timeout' });

    try { await mp.ref.update(updates); }
    catch (e) { retryIfUnchanged(g, mpClaimTimeout); }
}

async function mpClaimAbandon() {
    const g = mp.state;
    if (!g || mp.finished || g.status !== 'revive' || g.turn === currentUser.uid) return;
    try { await mp.ref.update({ status: 'finished', winner: currentUser.uid, endReason: 'abandon' }); }
    catch (e) { retryIfUnchanged(g, mpClaimAbandon); }
}

// ---------- revive / concede ----------
async function mpRevive() {
    const g = mp.state;
    if (!g || g.status !== 'revive' || g.turn !== currentUser.uid) return;
    const me = g[mp.me];
    const updates = {};
    updates[`${mp.me}/lives`] = 1;
    updates[`${mp.me}/revives`] = (me.revives || 0) + 1;
    updates.status = 'playing';
    updates.turnStartedAt = TS;
    updates.lastEvent = { by: currentUser.uid, text: 'revived with one life', at: TS };
    try {
        await mp.ref.update(updates);
        btnReturnMain.classList.remove('hide-element');
        setSystemMessage('revived! your turn.', false);
    } catch (e) {
        console.warn('[online] revive refused:', e);
        setSystemMessage("the revive didn't go through — the match may have ended.", true);
    }
}

async function mpConcede(reason) {
    const g = mp.state;
    if (!g || mp.finished || (g.status !== 'playing' && g.status !== 'revive')) return;
    try {
        await mp.ref.update({ status: 'finished', winner: g[mp.opp].uid, endReason: reason });
    } catch (e) {
        console.warn('[online] concede failed:', e);
    }
}

// initial mode-lock state — runs after all const definitions are initialized.
// Firebase CP re-applies on load.
try { applyModeLocks(totalUserCP); } catch (e) { console.warn('[engine] initial lock apply failed:', e); }
