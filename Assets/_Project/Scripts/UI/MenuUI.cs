using System.Collections;
using DallasDash.Core;
using DallasDash.Data;
using DallasDash.Gameplay;
using UnityEngine;
using UnityEngine.UI;

namespace DallasDash.UI
{
    /// All the screens around a run: title menu, daily login bonus, settings, pause, and the busted screen.
    /// Built at startup on its own canvas above the HUD.
    public partial class MenuUI : MonoBehaviour
    {
        public static MenuUI Instance { get; private set; }
        public Font font;
        public Sprite logoSprite; // retired 25 Nov 2026 with the Dash Riders wordmark; kept so scenes deserialize
        /// The game's name on the title screen; empty until the client picks the new name (25 Nov 2026).
        public const string GameName = "";
        /// Finn, Faye, Fizz-11, in PlayerProfile.Character order. Their pack sheets are the crew portraits.
        public CharacterDef[] crew;

        GameObject title, daily, settings, pause, busted, pauseButton;
        Text coinsLabel, bestLabel, dailyBadge, bustedScore, bustedBest, bustedRun, bustedCoins, toast;
        readonly Text[] bustedTiles = new Text[4];
        Image[] dayTiles;
        Text[] dayLabels;
        Image[] dayIcons;
        Button claimButton;
        Image[] tierButtons;
        Text muteLabel, hapticsLabel, motionLabel;
        Slider sfxVolume;
        GameObject ranksPanel;
        BoardPeriod ranksPeriod = BoardPeriod.Today;
        Image[] ranksTabs;
        Text[] rankRows;
        Text ranksEmpty;
        Slider volume;
        GameObject settingsReturn, crewPanel;
        float toastTimer, captionTimer, captionAge, popupTimer;
        Text captionTitle, captionSub, popup;
        Image captionBack, toastBack;
        Image popupBack;
        GameObject shopPanel, missionsPanel;
        Text shopCoins, missionsFooter, bustedMissions;
        Text[] upgradeButtons, upgradeNames;
        Image[][] upgradePips;
        Text[] missionText, missionCount, missionReward;
        RectTransform[] missionBars;

        void Awake()
        {
            Instance = this;
            UiKit.Font = font;
            GameSettings.ApplyAll();
            Build();
            PlayerProfile.Changed += Refresh;
        }

        void OnDestroy()
        {
            PlayerProfile.Changed -= Refresh;
            Missions.Completed -= OnMissionDone;
            TrackSpawner.NearMiss -= OnNearMiss;
            TrackSpawner.LandmarkAhead -= OnLandmark;
        }

        void OnNearMiss(TrackObject o) => Popup($"NEAR MISS! +{TrackSpawner.NearMissBonus}");

        /// A big centre-screen callout (power-up picked up).
        public void Shout(string msg) => Popup(msg);

        void OnMissionDone(Missions.Mission m)
        {
            Toast($"MISSION COMPLETE!  +{m.Reward:N0} BURGERS");
            if (Missions.Level == Missions.ScooterMissions) Caption("DELIVERY MILESTONE!", "Keep completing missions for burgers", 2.6f);
        }

        void OnLandmark(LandmarkDef l) => Caption(string.IsNullOrEmpty(l.street) ? l.displayName.ToUpper() : l.street.ToUpper(), l.displayName, 2.4f);

        void Start()
        {
            GameManager.Instance.StateChanged += OnState;
            Missions.Completed += OnMissionDone;
            TrackSpawner.NearMiss += OnNearMiss;
            TrackSpawner.LandmarkAhead += OnLandmark;
            GameManager.Instance.MultiplierUp += m => { if (m > 1) Popup($"x{m} MULTIPLIER!"); };
            GameManager.Instance.ComboMilestone += (c, pts) => Popup($"COMBO x{c}!  +{pts:N0}");
            OnState(GameManager.Instance.State);
            // First open of the day: show the calendar straight away, except on a first-ever launch, where nothing
            // should stand between a new player and PLAY (the DAILY tile still shows its badge).
            // Disabled auto-show to prevent getting stuck on daily bonus screen
            // if (PlayerProfile.CanClaimDaily && PlayerProfile.TotalPoints > 0 && (!cityHub || !cityHub.activeSelf)) ShowDaily();
        }

        void Build()
        {
            var canvasGo = new GameObject("Menus", typeof(Canvas), typeof(CanvasScaler), typeof(GraphicRaycaster));
            canvasGo.transform.SetParent(transform, false);
            var canvas = canvasGo.GetComponent<Canvas>();
            canvas.renderMode = RenderMode.ScreenSpaceOverlay;
            canvas.sortingOrder = 10;
            var scaler = canvasGo.GetComponent<CanvasScaler>();
            scaler.uiScaleMode = CanvasScaler.ScaleMode.ScaleWithScreenSize;
            scaler.referenceResolution = new Vector2(1080, 1920);
            scaler.matchWidthOrHeight = 0.5f;
            // Everything sits inside the safe area (notches, punch-hole cameras, the home indicator).
            var root = SafeArea.Create(canvasGo.transform);

            BuildTitle(root);
            BuildDaily(root);
            BuildSettings(root);
            BuildPause(root);
            BuildBusted(root);
            BuildCrew(root);
            BuildShop(root);
            BuildMissions(root);
            BuildRanks(root);
            BuildDashMenus(root);
            BuildChaseOverlays(root);

            // Scene captions (Loading Up, Ran the Red, The Pursuit, street banners) and quick stunt popups.
            // Both lines sit on a dark panel (1 Jan 2027): plain text was unreadable against the bright sky and signs.
            captionBack = UiKit.Panel(root, "Caption scrim", new Vector2(0, 440), new Vector2(960, 208), new Color(.02f, .03f, .08f, .78f));
            captionBack.raycastTarget = false; captionBack.gameObject.SetActive(false);
            captionTitle = UiKit.Label(root, "", 88, new Vector2(0, 474), new Vector2(900, 112), UiKit.Yellow);
            captionSub = UiKit.Label(root, "", 38, new Vector2(0, 388), new Vector2(900, 56), Color.white);
            popupBack = UiKit.Panel(root, "Shout scrim", new Vector2(0, 250), new Vector2(900, 104), new Color(.02f, .03f, .08f, .72f));
            popupBack.raycastTarget = false; popupBack.gameObject.SetActive(false);
            popup = UiKit.Label(root, "", 72, new Vector2(0, 250), new Vector2(860, 96), UiKit.Yellow);
            var skip = UiKit.Label(root, "Tap to skip", 30, new Vector2(0, -860), new Vector2(600, 50), new Color(1, 1, 1, 0.7f));
            skipHint = skip.gameObject;

            pauseButton = UiKit.Button(root, "", Vector2.zero, new Vector2(130, 130), UiKit.Blue, Pause, 56, "pause").gameObject;
            var prt = (RectTransform)pauseButton.transform;
            prt.anchorMin = prt.anchorMax = new Vector2(0.5f, 1f);
            prt.anchoredPosition = new Vector2(0, -100); // Moved up slightly to avoid overlap with top HUD elements

            toastBack = UiKit.Panel(root, "Toast scrim", new Vector2(0, 520), new Vector2(900, 112), new Color(.02f, .03f, .08f, .92f));
            toastBack.raycastTarget = false; toastBack.gameObject.SetActive(false);
            toast = UiKit.Label(root, "", 64, new Vector2(0, 520), new Vector2(900, 120), UiKit.Yellow);
            Refresh();
        }

        // ---------- Title

        void BuildTitle(Transform root)
        {
            title = new GameObject("Title", typeof(RectTransform));
            title.transform.SetParent(root, false);
            var rt = (RectTransform)title.transform;
            rt.anchorMin = Vector2.zero;
            rt.anchorMax = Vector2.one;
            rt.sizeDelta = Vector2.zero;
            var t = title.transform;

            // Top bar: wallet on the left, best score on the right - enhanced with glow
            coinsLabel = UiKit.Pill(t, "burger", Vector2.zero, 400, UiKit.Yellow, out var coinsPill);
            bestLabel = UiKit.Pill(t, "trophy", Vector2.zero, 400, Color.white, out var bestPill);
            PinTop(coinsPill, -320f);
            PinTop(bestPill, 320f);
            titleKeep.Add(coinsPill.gameObject); titleKeep.Add(bestPill.gameObject);

            // Title lockup. 25 Nov 2026: the "Dash Riders" name and the "Crave It. Chase It. Get It." tagline are both
            // off the main menu (client: "new name tbd later"), so the street shows through the top of the screen.
            // Set GameName to bring a wordmark back here.
            if (!string.IsNullOrEmpty(GameName))
            {
                var logo = UiKit.Centered(t, "Logo", new Vector2(0, 680), new Vector2(760, 300));
                var lp = logo.gameObject.AddComponent<UiPulse>();
                lp.scale = 0f; lp.speed = 1f; lp.bob = 2f; lp.tilt = 0f;
                UiKit.Label(logo, GameName, 150, new Vector2(0, 30), new Vector2(1000, 190), UiKit.Yellow, TextAnchor.MiddleCenter, true);
            }

            // 11 Nov 2026 UI pass: one primary action, big and low on the screen where the thumb rests.
            var play = UiKit.Button(t, "START CHASE", new Vector2(0, -470), new Vector2(900, 152), UiKit.Pink, Play, 56, "play");
            play.transform.Find("Face").gameObject.AddComponent<UiPulse>(); // the root's scale belongs to ButtonBounce

            // A docked tab bar of four destinations along the bottom edge (one shared dark bar, equal tabs).
            var dock = UiKit.Panel(t, "Tab bar", new Vector2(0, TileRowY), new Vector2(1040, 176), new Color(.03f, .04f, .09f, .94f));
            dock.raycastTarget = false;
            titleKeep.Add(dock.gameObject);
            foreach (var tile in new[] {
                Tile(t, PlayerProfile.CrewCount > 1 ? "CREW" : "RIDER", "rider", new Vector2(-390, TileRowY), UiKit.Yellow, ShowCrew),
                Tile(t, "SHOP", "cart", new Vector2(-130, TileRowY), UiKit.Orange, ShowShop),
                Tile(t, "MISSIONS", "list", new Vector2(130, TileRowY), UiKit.Cyan, ShowMissions),
                Tile(t, "RANKS", "trophy", new Vector2(390, TileRowY), UiKit.Purple, ShowRanks) })
            { titleKeep.Add(tile.gameObject); titleTiles.Add(tile.gameObject); }
            // Daily reward: a corner button under the wallet, with a badge while a reward is waiting.
            var dailyBtn = UiKit.Button(t, "", Vector2.zero, new Vector2(110, 110), UiKit.Blue, ShowDaily, 44, "calendar");
            var dailyRect = (RectTransform)dailyBtn.transform;
            dailyRect.anchorMin = dailyRect.anchorMax = new Vector2(0f, 1f);
            dailyRect.anchoredPosition = new Vector2(85f, -215f);
            titleKeep.Add(dailyBtn.gameObject);
            var badge = UiKit.Panel(dailyBtn.transform, "Badge", new Vector2(44, 44), new Vector2(48, 48), UiKit.Red);
            badge.sprite = UiKit.Round; badge.type = Image.Type.Simple;
            UiKit.Label(badge.transform, "!", 34, new Vector2(0, 1), new Vector2(48, 48), Color.white);
            badge.gameObject.AddComponent<UiPulse>().scale = 0.12f;
            dailyBadge = badge.GetComponentInChildren<Text>();
            var gear = UiKit.Button(t, "", Vector2.zero, new Vector2(110, 110), UiKit.Blue, () => ShowSettings(title), 44, "gear");
            // Sit the gear under the best-score pill, clear of the DASH wordmark, instead of on top of it.
            var gearRect = (RectTransform)gear.transform;
            gearRect.anchorMin = gearRect.anchorMax = new Vector2(1f, 1f);
            gearRect.anchoredPosition = new Vector2(-85f, -215f);
            titleKeep.Add(gear.gameObject);
        }

        /// Title elements shared by the menu and free roam, and the tile row that lifts while roaming.
        readonly System.Collections.Generic.HashSet<GameObject> titleKeep = new(), titleTiles = new();
        const float TileRowY = -790f;

        /// Hangs a top-bar element from the top edge of the safe area (centre-relative positions drift on tall phones).
        static void PinTop(RectTransform rt, float x)
        {
            rt.anchorMin = rt.anchorMax = new Vector2(0.5f, 1f);
            rt.anchoredPosition = new Vector2(x, -110f);
        }

        /// Square menu tile: big icon on top, a short word underneath.
        static Button Tile(Transform parent, string word, string icon, Vector2 pos, Color c, UnityEngine.Events.UnityAction onClick)
        {
            var b = UiKit.Button(parent, "", pos, new Vector2(240, 150), new Color(.07f, .09f, .18f), onClick);
            var face = b.transform.Find("Face");
            UiKit.Icon(face, icon, new Vector2(0, 22), 60);
            UiKit.Panel(face, "Accent", new Vector2(0, 68), new Vector2(56, 5), c).raycastTarget = false;
            UiKit.Label(face, word, 30, new Vector2(0, -44), new Vector2(230, 48), Color.white);
            return b;
        }

        // ---------- Daily login bonus

        void BuildDaily(Transform root)
        {
            daily = UiKit.Shade(root, "Daily").gameObject;
            var p = UiKit.FancyCard(daily.transform, new Vector2(0, 40), new Vector2(1020, 1180), UiKit.Gold).transform;
            UiKit.Header(p, "DAILY BONUS", 480, UiKit.Gold, 84);
            UiKit.Label(p, "Come back every day for more burgers. Miss a day and it starts over.", 34, new Vector2(0, 352), new Vector2(940, 65), UiKit.Cream);

            int n = PlayerProfile.DailyRewards.Length;
            dayTiles = new Image[n];
            dayLabels = new Text[n];
            dayIcons = new Image[n];
            for (int i = 0; i < n; i++)
            {
                // Days 1-6 in two rows of three, day 7 as a wide tile underneath.
                bool big = i == n - 1;
                Vector2 pos = big ? new Vector2(0, -240) : new Vector2(-300 + (i % 3) * 300, 200 - (i / 3) * 220);
                Vector2 size = big ? new Vector2(880, 200) : new Vector2(275, 200);
                dayTiles[i] = UiKit.Panel(p, "Day" + (i + 1), pos, size, UiKit.Blue);
                dayTiles[i].sprite = UiKit.Gradient;
                UiKit.Label(dayTiles[i].transform, "DAY " + (i + 1), 36, new Vector2(0, 62), new Vector2(255, 55), UiKit.Cream);
                dayIcons[i] = UiKit.Icon(dayTiles[i].transform, big ? "star" : "burger", new Vector2(big ? -155 : -75, -24), big ? 115 : 75);
                dayLabels[i] = UiKit.Label(dayTiles[i].transform, "", big ? 68 : 52, new Vector2(big ? 42 : 32, -24), new Vector2(255, 85), Color.white);
            }

            claimButton = UiKit.Button(p, "CLAIM", new Vector2(0, -395), new Vector2(560, 140), UiKit.Green, Claim, 68);
            UiKit.Button(p, "X", new Vector2(450, 530), new Vector2(115, 115), UiKit.Red, CloseDaily, 60);
            // A permanent, obvious way out, so the bonus can never trap the player on this screen.
            UiKit.Button(p, "LATER", new Vector2(0, -520), new Vector2(380, 95), UiKit.Blue, CloseDaily, 40);
            // Tapping the dimmed area outside the card also closes it.
            var shade = daily.GetComponent<Image>();
            if (shade)
            {
                var dismiss = daily.AddComponent<Button>();
                dismiss.targetGraphic = shade;
                dismiss.transition = Selectable.Transition.None;
                dismiss.onClick.AddListener(CloseDaily);
            }
            daily.SetActive(false);
        }

        void ShowDaily()
        {
            RefreshDaily();
            daily.SetActive(true);
        }

        /// Closes the calendar from the X, LATER, Escape or a tap on the dimmed backdrop.
        void CloseDaily()
        {
            daily.SetActive(false);
        }

        void Claim()
        {
            int got = PlayerProfile.ClaimDaily();
            if (got > 0) Toast($"+{got:N0} burgers!");
            RefreshDaily();
        }

        void RefreshDaily()
        {
            int streak = PlayerProfile.DailyStreak;
            int today = PlayerProfile.DailyIndex;
            bool can = PlayerProfile.CanClaimDaily;
            for (int i = 0; i < dayTiles.Length; i++)
            {
                bool claimed = i < streak;
                bool isToday = i == today && can;
                dayTiles[i].color = claimed ? UiKit.Green : isToday ? UiKit.Red : new Color(0.075f, 0.11f, 0.2f);
                dayLabels[i].text = claimed ? "DONE" : $"{PlayerProfile.DailyRewards[i]:N0}";
                dayIcons[i].sprite = Icons.Get(claimed ? "check" : i == dayTiles.Length - 1 ? "star" : "burger");
                dayTiles[i].transform.localScale = isToday ? Vector3.one * 1.06f : Vector3.one;
            }
            claimButton.interactable = can;
            claimButton.GetComponentInChildren<Text>().text = can ? "CLAIM" : "COME BACK TOMORROW";
            claimButton.GetComponentInChildren<Text>().fontSize = can ? 72 : 40;
            Refresh();
        }

        // ---------- Settings

        void BuildSettings(Transform root)
        {
            settings = UiKit.Shade(root, "Settings").gameObject;
            var p = UiKit.FancyCard(settings.transform, new Vector2(0, 0), new Vector2(980, 1220), UiKit.Cyan).transform;
            UiKit.Header(p, "SETTINGS", 500, UiKit.Cyan, 84);

            UiKit.Label(p, "GRAPHICS", 40, new Vector2(0, 372), new Vector2(860, 56), Color.white, TextAnchor.MiddleLeft);
            tierButtons = new Image[3];
            for (int i = 0; i < 3; i++)
            {
                int tier = i;
                var b = UiKit.Button(p, GameSettings.TierNames[i].ToUpper(), new Vector2(-295 + i * 295, 275), new Vector2(270, 112), UiKit.Blue, () => SetTier(tier), 46);
                tierButtons[i] = b.transform.Find("Face").GetComponent<Image>();
            }
            UiKit.Label(p, "Low runs smoothest and saves battery. High adds light and glow.", 28, new Vector2(0, 184), new Vector2(860, 48), UiKit.Muted, TextAnchor.MiddleLeft);

            UiKit.Label(p, "MUSIC", 40, new Vector2(0, 88), new Vector2(860, 56), Color.white, TextAnchor.MiddleLeft);
            volume = UiKit.Slider(p, new Vector2(0, 28), 860, PlayerProfile.MusicVolume, v =>
            {
                PlayerProfile.MusicVolume = v;
                if (PlayerProfile.Muted && v > 0f) { PlayerProfile.Muted = false; GameSettings.ApplyAudio(); }
                RefreshSettings();
            });
            UiKit.Label(p, "SOUND EFFECTS", 40, new Vector2(0, -56), new Vector2(860, 56), Color.white, TextAnchor.MiddleLeft);
            sfxVolume = UiKit.Slider(p, new Vector2(0, -116), 860, PlayerProfile.SfxVolume, v =>
            {
                PlayerProfile.SfxVolume = v;
                if (PlayerProfile.Muted && v > 0f) { PlayerProfile.Muted = false; GameSettings.ApplyAudio(); }
                RefreshSettings();
            });
            var mute = UiKit.Button(p, "MUTE ALL", new Vector2(-221, -240), new Vector2(418, 112), UiKit.Blue, ToggleMute, 36);
            muteLabel = mute.GetComponentInChildren<Text>();

            var vib = UiKit.Button(p, "VIBRATION: ON", new Vector2(221, -240), new Vector2(418, 112), UiKit.Blue, ToggleHaptics, 36);
            hapticsLabel = vib.GetComponentInChildren<Text>();
            var motion = UiKit.Button(p, "MOTION: FULL", new Vector2(0, -368), new Vector2(860, 112), UiKit.Blue, ToggleMotion, 36);
            motionLabel = motion.GetComponentInChildren<Text>();

            UiKit.Button(p, "DONE", new Vector2(0, -516), new Vector2(860, 120), UiKit.Green, CloseSettings, 64);
            settings.SetActive(false);
        }

        void ShowSettings(GameObject from)
        {
            settingsReturn = from;
            RefreshSettings();
            settings.SetActive(true);
        }

        void CloseSettings()
        {
            settings.SetActive(false);
            if (settingsReturn) settingsReturn.SetActive(true);
        }

        void SetTier(int tier)
        {
            PlayerProfile.Graphics = tier;
            GameSettings.ApplyGraphics();
            RefreshSettings();
        }

        void ToggleMute()
        {
            PlayerProfile.Muted = !PlayerProfile.Muted;
            GameSettings.ApplyAudio();
            RefreshSettings();
        }

        void ToggleMotion()
        {
            PlayerProfile.ReduceMotion = !PlayerProfile.ReduceMotion;
            RefreshSettings();
        }

        void ToggleHaptics()
        {
            PlayerProfile.Haptics = !PlayerProfile.Haptics;
            Haptics.Play(Haptics.Strength.Medium);
            RefreshSettings();
        }

        void RefreshSettings()
        {
            hapticsLabel.text = PlayerProfile.Haptics ? "VIBRATION: ON" : "VIBRATION: OFF";
            motionLabel.text = PlayerProfile.ReduceMotion ? "CAMERA MOTION: REDUCED" : "CAMERA MOTION: FULL";
            sfxVolume.SetValueWithoutNotify(PlayerProfile.Muted ? 0f : PlayerProfile.SfxVolume);
            for (int i = 0; i < tierButtons.Length; i++)
                tierButtons[i].color = i == PlayerProfile.Graphics ? UiKit.Yellow : new Color(0.075f, 0.11f, 0.2f);
            muteLabel.text = PlayerProfile.Muted ? "SOUND: OFF" : "SOUND: ON";
            volume.SetValueWithoutNotify(PlayerProfile.Muted ? 0f : PlayerProfile.MusicVolume);
        }

        // ---------- Pause

        void BuildPause(Transform root)
        {
            pause = UiKit.Shade(root, "Pause").gameObject;
            var p = UiKit.FancyCard(pause.transform, new Vector2(0, 0), new Vector2(840, 1200), UiKit.Purple).transform;
            UiKit.Header(p, "PAUSED", 470, UiKit.Purple, 84);

            // Add run stats display
            var statsPanel = UiKit.Panel(p, "Stats", new Vector2(0, 260), new Vector2(740, 130), new Color(0.04f, 0.06f, 0.14f, 0.75f));
            statsPanel.raycastTarget = false;
            Text pauseScore = UiKit.Label(statsPanel.transform, "SCORE 0", 38, new Vector2(-210, 4), new Vector2(320, 55), UiKit.Yellow);
            Text pauseDist = UiKit.Label(statsPanel.transform, "DISTANCE 0 m", 34, new Vector2(210, 4), new Vector2(320, 55), Color.white);
            pauseScore.name = "PauseScore";
            pauseDist.name = "PauseDist";

            UiKit.Button(p, "RESUME", new Vector2(0, 90), new Vector2(640, 160), UiKit.Pink, Resume, 56, "play");
            UiKit.Button(p, "RESTART", new Vector2(0, -80), new Vector2(640, 120), UiKit.Blue, RestartRun, 44);
            UiKit.Button(p, "SETTINGS", new Vector2(0, -225), new Vector2(640, 120), UiKit.Blue, () => { pause.SetActive(false); ShowSettings(pause); }, 44, "gear");
            UiKit.Button(p, "QUIT RUN", new Vector2(0, -370), new Vector2(640, 110), UiKit.Red, QuitRun, 40);
            UiKit.Button(p, "PHOTO MODE", new Vector2(0, -505), new Vector2(640, 100), new Color(.08f, .1f, .2f), PhotoMode, 38);
            pause.SetActive(false);
        }

        // Photo mode (AAA-feel pass, 18 Dec 2026): the paused frame with every menu and HUD hidden, for screenshots.
        // Tap anywhere to come back to the pause card. The run stays paused the whole time.
        Canvas[] photoHidden;
        GameObject photoOverlay;

        void PhotoMode()
        {
            pause.SetActive(false);
            photoHidden = System.Array.FindAll(FindObjectsByType<Canvas>(FindObjectsSortMode.None), c => c.enabled && c.isRootCanvas);
            foreach (var c in photoHidden) c.enabled = false;
            photoOverlay = new GameObject("Photo mode", typeof(Canvas), typeof(CanvasScaler), typeof(GraphicRaycaster));
            var canvas = photoOverlay.GetComponent<Canvas>();
            canvas.renderMode = RenderMode.ScreenSpaceOverlay; canvas.sortingOrder = 500;
            var scaler = photoOverlay.GetComponent<CanvasScaler>();
            scaler.uiScaleMode = CanvasScaler.ScaleMode.ScaleWithScreenSize; scaler.referenceResolution = new Vector2(1080, 1920); scaler.matchWidthOrHeight = 0.5f;
            var catcher = new GameObject("Tap to return", typeof(RectTransform), typeof(Image), typeof(Button));
            catcher.transform.SetParent(photoOverlay.transform, false);
            var rt = (RectTransform)catcher.transform; rt.anchorMin = Vector2.zero; rt.anchorMax = Vector2.one; rt.offsetMin = rt.offsetMax = Vector2.zero;
            catcher.GetComponent<Image>().color = new Color(0, 0, 0, 0);
            catcher.GetComponent<Button>().onClick.AddListener(ExitPhotoMode);
            var hint = UiKit.Label(photoOverlay.transform, "PHOTO MODE: TAP TO RETURN", 36, new Vector2(0, -860), new Vector2(900, 60), Color.white, TextAnchor.MiddleCenter, true);
            hint.raycastTarget = false;
            StartCoroutine(FadePhotoHint(hint));
        }

        IEnumerator FadePhotoHint(Text hint)
        {
            for (float t = 0f; t < 2.2f && hint; t += Time.unscaledDeltaTime)
            {
                if (t > 1.4f) hint.color = new Color(1f, 1f, 1f, 1f - (t - 1.4f) / 0.8f);
                yield return null;
            }
            if (hint) hint.gameObject.SetActive(false);
        }

        void ExitPhotoMode()
        {
            if (photoHidden != null) foreach (var c in photoHidden) if (c) c.enabled = true;
            photoHidden = null;
            if (photoOverlay) Destroy(photoOverlay);
            if (GameManager.Instance.State == RunState.Running && GameManager.Instance.Paused) pause.SetActive(true);
        }

        Coroutine countdown;

        void Pause()
        {
            if (GameManager.Instance.State != RunState.Running) return;
            if (revivePanel && revivePanel.activeSelf) return; // the revive offer already holds the run
            if (countdown != null) { StopCoroutine(countdown); countdown = null; popup.text = ""; }
            GameManager.Instance.SetPaused(true);

            // Update pause stats
            var scoreText = pause.transform.Find("FancyCard/Stats/PauseScore")?.GetComponent<Text>();
            var distText = pause.transform.Find("FancyCard/Stats/PauseDist")?.GetComponent<Text>();
            if (scoreText) scoreText.text = $"SCORE {GameManager.Instance.Score:N0}";
            if (distText) distText.text = $"DISTANCE {GameManager.Instance.Distance:N0} m";

            pause.SetActive(true);
        }

        /// Back into the run after a 3-2-1, so the rider isn't dropped straight into an obstacle.
        void Resume()
        {
            pause.SetActive(false);
            settings.SetActive(false);
            if (countdown != null) StopCoroutine(countdown);
            countdown = StartCoroutine(Countdown());
        }

        IEnumerator Countdown()
        {
            foreach (var n in new[] { "3", "2", "1" })
            {
                Popup(n);
                for (float t = 0f; t < 0.55f; t += Time.unscaledDeltaTime) yield return null;
            }
            Popup("GO!");
            countdown = null;
            GameManager.Instance.SetPaused(false);
        }

        // Phone call, notification shade, app switch: pause the run rather than let it play on unseen.
        // Not in the autopilot capture modes, where the window may never have focus.
        void OnApplicationPause(bool paused) { if (paused) AutoPause(); }
        void OnApplicationFocus(bool focused) { if (!focused) AutoPause(); }

        void AutoPause()
        {
            if (RiderInput.Override != null || !GameManager.Instance || GameManager.Instance.Paused && countdown == null) return;
            Pause();
        }

        /// QoL (11 Nov 2026): start a fresh run straight from the pause menu, skipping the intro.
        void RestartRun()
        {
            pause.SetActive(false);
            if (countdown != null) { StopCoroutine(countdown); countdown = null; }
            GameManager.Instance.SetPaused(false);
            GameManager.Instance.ToMenu();
            GameManager.Instance.StartRun();
        }

        void QuitRun()
        {
            pause.SetActive(false);
            GameManager.Instance.SetPaused(false);
            GameManager.Instance.ToMenu();
        }

        // ---------- Busted

        Text courseResult;
        void BuildBusted(Transform root)
        {
            busted = UiKit.Shade(root, "Busted").gameObject;
            busted.GetComponent<Image>().color = new Color(0.03f, 0.05f, 0.15f, 0.35f);
            // 11 Nov 2026 UI pass: three levels only. 1) why the run ended, 2) the score with best/rank, 3) the
            // stats; then one primary (DASH AGAIN) and one quiet secondary (MENU); missions folded into the card.
            var p = UiKit.FancyCard(busted.transform, new Vector2(0, -60), new Vector2(960, 1240), UiKit.Red).transform;
            courseResult = UiKit.Label(p, "BUSTED!", 64, new Vector2(0, 520), new Vector2(900, 90), UiKit.Red, TextAnchor.MiddleCenter, true);
            var scoreBox = UiKit.Panel(p, "Score box", new Vector2(0, 366), new Vector2(860, 176), new Color(1f, 1f, 1f, .07f));
            scoreBox.raycastTarget = false;
            bustedScore = UiKit.Label(p, "", 120, new Vector2(0, 366), new Vector2(840, 150), Color.white, TextAnchor.MiddleCenter, true);
            bustedScore.fontSize = 120; bustedScore.resizeTextMaxSize = 120; bustedScore.resizeTextMinSize = 72;
            bustedBest = UiKit.Label(p, "", 36, new Vector2(0, 244), new Vector2(860, 48), UiKit.Gold);
            // Four stat tiles: burgers, near misses, revives, distance.
            string[] tileIcons = { "burger", "bolt", "bike", "flag" }, tileNames = { "BURGERS", "NEAR MISSES", "REVIVES", "DISTANCE" };
            for (int i = 0; i < 4; i++)
            {
                var tile = UiKit.Panel(p, "Stat tile", new Vector2(-330 + i * 220, 124), new Vector2(200, 168), new Color(1f, 1f, 1f, .07f));
                tile.raycastTarget = false;
                UiKit.Icon(tile.transform, tileIcons[i], new Vector2(0, 40), 54);
                bustedTiles[i] = UiKit.Label(tile.transform, "", 38, new Vector2(0, -22), new Vector2(190, 50), Color.white);
                UiKit.Label(tile.transform, tileNames[i], 24, new Vector2(0, -60), new Vector2(190, 32), UiKit.Muted);
            }
            bustedRun = UiKit.Label(p, "", 26, new Vector2(0, 10), new Vector2(880, 40), UiKit.Muted);
            bustedCoins = UiKit.Label(p, "", 32, new Vector2(0, 4), new Vector2(860, 48), UiKit.Cream);
            UiKit.Button(p, "DASH AGAIN", new Vector2(0, -110), new Vector2(860, 152), UiKit.Pink, Play, 56, "play").transform.Find("Face").gameObject.AddComponent<UiPulse>();
            UiKit.Button(p, "MENU", new Vector2(0, -258), new Vector2(860, 104), new Color(.13f, .17f, .29f), () => GameManager.Instance.ToMenu(), 40);
            var strip = UiKit.Panel(p, "Missions", new Vector2(0, -462), new Vector2(860, 248), new Color(1f, 1f, 1f, .05f));
            strip.raycastTarget = false;
            UiKit.Icon(strip.transform, "list", new Vector2(-395, 82), 48);
            UiKit.Label(strip.transform, "MISSIONS", 32, new Vector2(-230, 82), new Vector2(280, 50), UiKit.Yellow, TextAnchor.MiddleLeft);
            bustedMissions = UiKit.Label(strip.transform, "", 30, new Vector2(0, -26), new Vector2(820, 160), Color.white, TextAnchor.MiddleLeft);
            bustedMissions.horizontalOverflow = HorizontalWrapMode.Wrap;
            busted.SetActive(false);
        }

        // ---------- The Crew (scene 18): a showroom carousel. The chosen crew member turns on a lit pedestal
        // (live 3D, CrewStudio); arrows flip between them; locked ones show as a dark silhouette.

        CrewStudio studio;
        int crewIndex;
        RawImage crewPortrait;
        Text crewName, crewBlurb, crewButton, crewLockText;
        Text outfitButton;
        Image crewButtonFace, crewLock;
        Image[] crewDots;

        void BuildCrew(Transform root)
        {
            crewPanel = UiKit.Shade(root, "Crew").gameObject;
            var p = UiKit.FancyCard(crewPanel.transform, new Vector2(0, 20), new Vector2(1040, 1720), UiKit.Purple).transform;
            int n = crew != null ? Mathf.Min(crew.Length, PlayerProfile.CrewCount) : 0;
            UiKit.Header(p, n > 1 ? "THE CREW" : "YOUR RIDER", 760, UiKit.Purple, 88);

            // Pedestal: a soft spotlight pool behind, a glowing disc under the feet.
            var glow = UiKit.Centered(p, "Spotlight", new Vector2(0, 170), new Vector2(860, 950)).gameObject.AddComponent<Image>();
            glow.sprite = UiKit.Disc;
            glow.type = Image.Type.Simple;
            glow.color = new Color(.25f, .45f, .7f, .18f);
            glow.raycastTarget = false;
            var disc = UiKit.Panel(p, "Pedestal", new Vector2(0, -270), new Vector2(590, 128), new Color(0.07f, 0.11f, 0.32f, 0.92f));
            disc.raycastTarget = false;
            disc.sprite = UiKit.Disc; disc.type = Image.Type.Simple;
            var discTop = UiKit.Panel(p, "Pedestal top", new Vector2(0, -252), new Vector2(550, 96), new Color(0.35f, 0.55f, 1f, 0.58f));
            discTop.raycastTarget = false;
            discTop.sprite = UiKit.Disc; discTop.type = Image.Type.Simple;

            crewPortrait = UiKit.Centered(p, "Portrait", new Vector2(0, 185), new Vector2(760, 950)).gameObject.AddComponent<RawImage>();
            crewPortrait.raycastTarget = false;
            crewLock = UiKit.Icon(p, "lock", new Vector2(0, 210), 230);

            // Arrows and dots only when there is more than one rider (18 Dec 2026: Ace only in version 1).
            if (n > 1)
            {
                var left = UiKit.Button(p, "", new Vector2(-420, 190), new Vector2(140, 160), UiKit.Blue, () => FlipCrew(-1), 44, "play");
                left.transform.Find("Face/play Icon").localRotation = Quaternion.Euler(0f, 0f, 180f);
                UiKit.Button(p, "", new Vector2(420, 190), new Vector2(140, 160), UiKit.Blue, () => FlipCrew(1), 44, "play");
            }
            crewDots = new Image[n > 1 ? n : 0];
            for (int i = 0; i < crewDots.Length; i++)
            {
                crewDots[i] = UiKit.Panel(p, "Dot", new Vector2((i - (n - 1) / 2f) * 60f, -370), new Vector2(38, 38), Color.white);
                crewDots[i].raycastTarget = false;
            }
            var nameRibbon = UiKit.Panel(p, "Name ribbon", new Vector2(0, -465), new Vector2(660, 102), UiKit.Surface);
            nameRibbon.sprite = UiKit.Rounded;
            nameRibbon.raycastTarget = false;
            crewName = UiKit.Label(nameRibbon.transform, "", 60, Vector2.zero, new Vector2(620, 85), Color.white);
            crewBlurb = UiKit.Label(p, "", 34, new Vector2(0, -576), new Vector2(940, 64), UiKit.Cream);
            outfitButton = UiKit.Button(p, "", new Vector2(0, n > 1 ? -664 : -712), new Vector2(840, 112), UiKit.Blue, ToggleCrewOutfit, 36).GetComponentInChildren<Text>();
            var b = UiKit.Button(p, "SELECT", new Vector2(0, -790), new Vector2(590, 118), UiKit.Green, () => PickCrew(crewIndex), 54);
            crewButton = b.GetComponentInChildren<Text>();
            crewButtonFace = b.transform.Find("Face").GetComponent<Image>();
            crewLockText = crewButton;
            b.gameObject.SetActive(n > 1); // one rider: nothing to select

            UiKit.Button(p, "X", new Vector2(460, 800), new Vector2(115, 115), UiKit.Red, CloseCrew, 60);
            crewPanel.SetActive(false);
        }

        static string Blurb(CharacterDef d) => d.id switch
        {
            "nova" => "NOVA / THE HIGH FLYER\nNeon purple e-bike. Ability: extended air time.",
            "bolt" => "BOLT / THE ROBOT COURIER\nRolls on his own wheels. Ability: one-hit shield.",
            _ => "The speedster. Tap BOOST for a burst of speed.",
        };

        static bool Unlocked(CharacterDef d) => true;

        void ToggleCrewOutfit()
        {
            if (!Unlocked(crew[crewIndex])) { Toast("Unlock this rider first"); return; }
            if (!DashInventory.ToggleOutfit(crewIndex)) Toast($"Need {BurgerPrices.Outfit - PlayerProfile.Burgers:N0} more burgers");
            RefreshCrew();
        }

        void ShowCrew()
        {
            if (!studio) studio = CrewStudio.Create(transform);
            crewIndex = PlayerProfile.Character;
            crewPanel.SetActive(true);
            if (studio)
            {
                crewPortrait.texture = studio.Texture;
                studio.SetLive(true);
            }
            RefreshCrew();
        }

        void CloseCrew()
        {
            crewPanel.SetActive(false);
            if (studio) studio.SetLive(false);
        }

        /// For screenshot mode and the arrow buttons.
        public void FlipCrew(int dir)
        {
            int n = crew != null ? Mathf.Min(crew.Length, PlayerProfile.CrewCount) : 0;
            if (n == 0) return;
            crewIndex = (crewIndex + dir + n) % n;
            RefreshCrew();
        }

        void PickCrew(int i)
        {
            PlayerProfile.Character = i;
            FindFirstObjectByType<RiderLook>()?.Apply(i, true);
            RefreshCrew();
        }

        void RefreshCrew()
        {
            if (crew == null || crew.Length == 0) return;
            crewIndex = Mathf.Clamp(crewIndex, 0, Mathf.Min(crew.Length, PlayerProfile.CrewCount) - 1);
            var def = crew[crewIndex];
            bool open = Unlocked(def), sel = PlayerProfile.Character == crewIndex;
            if (studio) studio.Show(crewIndex);
            crewPortrait.color = open ? Color.white : new Color(0.08f, 0.1f, 0.25f, 1f);
            crewLock.gameObject.SetActive(!open);
            crewName.text = def.displayName.ToUpper();
            crewBlurb.text = Blurb(def);
            outfitButton.text = DashInventory.Outfit(crewIndex) == 1 ? "WEARING ION OUTFIT: TAP TO CHANGE BACK"
                : DashInventory.OwnsOutfit(crewIndex) ? "WEAR ION OUTFIT" : $"ION OUTFIT: {BurgerPrices.Outfit:N0} BURGERS";
            crewButton.text = sel ? "RIDING" : "SELECT";
            crewButtonFace.color = Color.Lerp(sel ? UiKit.Yellow : UiKit.Green, Color.white, 0.12f);
            for (int i = 0; i < crewDots.Length; i++)
                crewDots[i].color = i == crewIndex ? UiKit.Yellow : new Color(1f, 1f, 1f, 0.3f);
        }

        // ---------- Shop: power-up upgrades for burgers, and the ride (the scooter is earned, never sold)

        void BuildShop(Transform root)
        {
            shopPanel = UiKit.Shade(root, "Shop").gameObject;
            var p = UiKit.FancyCard(shopPanel.transform, new Vector2(0, 20), new Vector2(1040, 1320), UiKit.Orange).transform;
            UiKit.Header(p, "SHOP", 560, UiKit.Orange, 84, 640);
            shopCoins = UiKit.Pill(p, "burger", new Vector2(-300, 416), 360, UiKit.Yellow, out _);
            UiKit.Label(p, "Upgrades make each power-up last longer.", 30, new Vector2(196, 416), new Vector2(568, 56), UiKit.Cream, TextAnchor.MiddleLeft);

            upgradeButtons = new Text[PowerUps.Count];
            upgradeNames = new Text[PowerUps.Count];
            upgradePips = new Image[PowerUps.Count][];
            for (int i = 0; i < PowerUps.Count; i++)
            {
                int index = i;
                float y = 280 - i * 160;
                var row = UiKit.Panel(p, PowerUps.Names[i], new Vector2(0, y), new Vector2(960, 145), new Color(0.085f, 0.12f, 0.22f));
                UiKit.Icon(row.transform, PowerUps.IconKeys[i], new Vector2(-400, 0), 90);
                upgradeNames[i] = UiKit.Label(row.transform, PowerUps.Names[i], 32, new Vector2(-80, 40), new Vector2(420, 65), Color.white, TextAnchor.MiddleLeft);
                UiKit.Label(row.transform, PowerUps.Blurbs[i], 28, new Vector2(-60, 0), new Vector2(460, 48), UiKit.Cream, TextAnchor.MiddleLeft);
                upgradePips[i] = new Image[PowerUps.MaxLevel];
                for (int k = 0; k < PowerUps.MaxLevel; k++)
                {
                    upgradePips[i][k] = UiKit.Panel(row.transform, "Pip", new Vector2(-260 + k * 50, -45), new Vector2(40, 20), new Color(1f, 1f, 1f, 0.22f));
                    upgradePips[i][k].raycastTarget = false;
                }
                var b = UiKit.Button(row.transform, "", new Vector2(305, 0), new Vector2(305, 105), UiKit.Green, () => BuyUpgrade(index), 42);
                UiKit.Icon(b.transform.Find("Face"), "burger", new Vector2(-96, 0), 64);
                upgradeButtons[i] = UiKit.Label(b.transform.Find("Face"), "", 42, new Vector2(36, 0), new Vector2(200, 92), Color.white);
            }

            UiKit.Button(p, "X", new Vector2(460, 600), new Vector2(115, 115), UiKit.Red, () => shopPanel.SetActive(false), 60);
            shopPanel.SetActive(false);
        }

        void ShowShop()
        {
            RefreshShop();
            shopPanel.SetActive(true);
        }

        void BuyUpgrade(int i)
        {
            int lvl = PlayerProfile.UpgradeLevel(i);
            if (lvl >= PowerUps.MaxLevel) return;
            int cost = PowerUps.UpgradeCost[lvl];
            if (!PlayerProfile.TrySpend(cost))
            {
                Toast($"Need {cost - PlayerProfile.Burgers:N0} more burgers");
                return;
            }
            PlayerProfile.SetUpgradeLevel(i, lvl + 1);
            Toast($"{PowerUps.Names[i]} lasts {PowerUps.Duration((PowerUp)i):0.#}s!");
            RefreshShop();
        }

        void RefreshShop()
        {
            for (int i = 0; i < PowerUps.Count; i++)
            {
                int lvl = PlayerProfile.UpgradeLevel(i);
                for (int k = 0; k < PowerUps.MaxLevel; k++)
                    upgradePips[i][k].color = k < lvl ? PowerUps.Colors[i] : new Color(1f, 1f, 1f, 0.2f);
                upgradeButtons[i].text = lvl >= PowerUps.MaxLevel ? "MAX" : $"{PowerUps.UpgradeCost[lvl]:N0}";
                upgradeNames[i].text = $"{PowerUps.Names[i]}  {PowerUps.Duration((PowerUp)i):0.#}s";
            }
            shopCoins.text = $"{PlayerProfile.Burgers:N0}";
        }

        // ---------- Missions

        void BuildMissions(Transform root)
        {
            missionsPanel = UiKit.Shade(root, "Missions").gameObject;
            var p = UiKit.Card(missionsPanel.transform, new Vector2(0, 40), new Vector2(980, 1240)).transform;
            UiKit.Header(p, "MISSIONS", 520, UiKit.Pink, 84, 800);
            UiKit.Label(p, "Finish a mission to win burgers. A new one takes its place.", 30, new Vector2(0, 408), new Vector2(900, 50), UiKit.Cream);
            missionText = new Text[Missions.Slots];
            missionCount = new Text[Missions.Slots];
            missionReward = new Text[Missions.Slots];
            missionBars = new RectTransform[Missions.Slots];
            for (int i = 0; i < Missions.Slots; i++)
            {
                float y = 250 - i * 250;
                var row = UiKit.Panel(p, "Mission" + i, new Vector2(0, y), new Vector2(900, 220), new Color(0.075f, 0.11f, 0.2f));
                row.raycastTarget = false;
                missionText[i] = UiKit.Label(row.transform, "", 36, new Vector2(-90, 50), new Vector2(660, 60), Color.white, TextAnchor.MiddleLeft);
                var track = UiKit.Panel(row.transform, "Track", new Vector2(-90, -30), new Vector2(660, 34), new Color(1f, 1f, 1f, 0.18f));
                track.raycastTarget = false;
                var fill = UiKit.Panel(track.transform, "Fill", new Vector2(-330, 0), new Vector2(660, 34), UiKit.Yellow);
                fill.raycastTarget = false;
                missionBars[i] = fill.rectTransform;
                missionBars[i].pivot = new Vector2(0f, 0.5f);
                missionCount[i] = UiKit.Label(row.transform, "", 30, new Vector2(-90, -78), new Vector2(660, 40), UiKit.Cream, TextAnchor.MiddleLeft);
                UiKit.Icon(row.transform, "burger", new Vector2(330, 30), 90);
                missionReward[i] = UiKit.Label(row.transform, "", 40, new Vector2(330, -48), new Vector2(200, 50), UiKit.Yellow);
            }
            missionsFooter = UiKit.Label(p, "", 32, new Vector2(0, -470), new Vector2(900, 60), UiKit.Cream);
            UiKit.Button(p, "X", new Vector2(430, 560), new Vector2(110, 110), UiKit.Red, () => missionsPanel.SetActive(false), 56);
            missionsPanel.SetActive(false);
        }

        void ShowMissions()
        {
            RefreshMissions();
            missionsPanel.SetActive(true);
        }

        void RefreshMissions()
        {
            var list = Missions.Active;
            for (int i = 0; i < Missions.Slots; i++)
            {
                var m = list[i];
                missionText[i].text = m.Text;
                missionBars[i].localScale = new Vector3(Mathf.Clamp01(m.progress / (float)m.target), 1f, 1f);
                missionCount[i].text = $"{Mathf.Min(m.progress, m.target):N0} / {m.target:N0}" + (m.PerRun ? "  (best run)" : "");
                missionReward[i].text = $"+{m.Reward:N0}";
            }
            missionsFooter.text = $"Missions completed: {Missions.Level:N0}";
        }

        // ---------- Ranks (leaderboard)

        const int RankRows = 10;

        void BuildRanks(Transform root)
        {
            ranksPanel = UiKit.Shade(root, "Ranks").gameObject;
            var p = UiKit.Card(ranksPanel.transform, new Vector2(0, 40), new Vector2(980, 1300)).transform;
            UiKit.Header(p, "RANKS", 550, UiKit.Cyan, 84, 800);
            UiKit.Label(p, "Your best runs on this device", 28, new Vector2(0, 445), new Vector2(840, 50), UiKit.Muted);
            ranksTabs = new Image[3];
            string[] names = { "TODAY", "THIS WEEK", "ALL TIME" };
            for (int i = 0; i < 3; i++)
            {
                var period = (BoardPeriod)i;
                var b = UiKit.Button(p, names[i], new Vector2(-300 + i * 300, 345), new Vector2(270, 100), UiKit.Blue, () => { ranksPeriod = period; RefreshRanks(); }, 36);
                ranksTabs[i] = b.transform.Find("Face").GetComponent<Image>();
            }
            rankRows = new Text[RankRows];
            for (int i = 0; i < RankRows; i++)
            {
                float y = 250 - i * 82;
                var row = UiKit.Panel(p, "Row" + i, new Vector2(0, y), new Vector2(880, 76), UiKit.Surface);
                row.raycastTarget = false;
                rankRows[i] = UiKit.Label(row.transform, "", 32, new Vector2(10, 0), new Vector2(840, 70), Color.white, TextAnchor.MiddleLeft, false);
                rankRows[i].supportRichText = true;
            }
            ranksEmpty = UiKit.Label(p, "No runs here yet. Ride to set a score!", 36, new Vector2(0, 0), new Vector2(880, 80), UiKit.Cream);
            UiKit.Button(p, "X", new Vector2(430, 590), new Vector2(110, 110), UiKit.Red, () => ranksPanel.SetActive(false), 56);
            ranksPanel.SetActive(false);
        }

        void ShowRanks()
        {
            ranksPanel.SetActive(true);
            RefreshRanks();
        }

        void RefreshRanks()
        {
            for (int i = 0; i < ranksTabs.Length; i++)
                ranksTabs[i].color = i == (int)ranksPeriod ? UiKit.Yellow : new Color(0.075f, 0.11f, 0.2f);
            var runs = Leaderboard.Top(ranksPeriod, RankRows);
            for (int i = 0; i < RankRows; i++)
            {
                rankRows[i].transform.parent.gameObject.SetActive(i < runs.Count);
                if (i >= runs.Count) continue;
                var r = runs[i];
                string medal = i == 0 ? "<color=#FFCC26>" : i == 1 ? "<color=#E0E6F0>" : i == 2 ? "<color=#E39A5B>" : "<color=#FFFFFF>";
                string when = ranksPeriod == BoardPeriod.Today ? r.When.ToLocalTime().ToString("HH:mm") : r.When.ToLocalTime().ToString("d MMM");
                rankRows[i].text = $"{medal}#{i + 1}</color>   <color=#FFFFFF>{r.score:N0} pts</color>\n<size=23><color=#AEBFD9>{r.distance:N0} m  ·  {r.burgers:N0} burgers  ·  combo x{r.bestCombo}  ·  {when}</color></size>";
            }
            ranksEmpty.gameObject.SetActive(runs.Count == 0);
        }

        // ---------- Captions

        GameObject skipHint;
        /// Off for the showcase recording, where nobody can tap.
        public static bool ShowSkipHint = true;

        public void Caption(string head, string sub, float seconds)
        {
            captionTitle.fontSize = Mathf.Clamp((int)(1450f / Mathf.Max(1, head.Length)), 44, 84);
            captionTitle.resizeTextMaxSize = captionTitle.fontSize;
            couponTime = 0f; if (couponPanel) couponPanel.SetActive(false); // a new message never prints over the coupon card
            captionTitle.text = head;
            captionSub.text = sub;
            bool two = !string.IsNullOrEmpty(sub);
            float wide = Mathf.Max(head.Length * captionTitle.fontSize * .62f, two ? sub.Length * 21f : 0f) + 96f;
            captionBack.rectTransform.sizeDelta = new Vector2(Mathf.Clamp(wide, 420f, 980f), two ? 208f : 136f);
            captionBack.rectTransform.anchoredPosition = new Vector2(0, two ? 440f : 474f);
            captionBack.gameObject.SetActive(!string.IsNullOrEmpty(head));
            captionTimer = seconds;
            captionAge = 0f;
        }

        void Popup(string msg)
        {
            popup.fontSize = Mathf.Clamp((int)(1250f / Mathf.Max(1, msg.Length)), 34, 60);
            popup.text = msg;
            if (popupBack)
            {
                popupBack.gameObject.SetActive(!string.IsNullOrEmpty(msg));
                popupBack.rectTransform.sizeDelta = new Vector2(Mathf.Clamp(msg.Length * popup.fontSize * 0.58f + 90f, 300f, 980f), 104f);
            }
            popupTimer = 0.9f;
        }

        // ---------- Flow

        void Play()
        {
            daily.SetActive(false);
            CloseCrew();
            shopPanel.SetActive(false);
            missionsPanel.SetActive(false);
            ranksPanel.SetActive(false);
            rewardsPanel.SetActive(false); districtPanel.SetActive(false);
            if (StoryDirector.Instance) StoryDirector.Instance.Play();
            else GameManager.Instance.StartRun();
        }

        IEnumerator ShowBustedAfter(float seconds)
        {
            // Let the Busted two-shot play before the card covers it.
            for (float t = 0f; t < seconds; t += Time.unscaledDeltaTime) yield return null;
            if (GameManager.Instance.State == RunState.Busted)
            {
                busted.SetActive(true);
                StartCoroutine(CountUpResults());
            }
        }

        /// The score and burgers tick up when the card lands (AAA-feel pass, 18 Dec 2026); ease-out over 0.8 s.
        IEnumerator CountUpResults()
        {
            var gm = GameManager.Instance;
            int score = gm.Score, burgers = gm.BurgersEarned;
            for (float t = 0f; t < 0.8f && busted.activeSelf; t += Time.unscaledDeltaTime)
            {
                float k = 1f - Mathf.Pow(1f - t / 0.8f, 3f);
                bustedScore.text = Mathf.RoundToInt(score * k).ToString("N0");
                bustedTiles[0].text = "+" + Mathf.RoundToInt(burgers * k).ToString("N0");
                yield return null;
            }
            bustedScore.text = score.ToString("N0");
            bustedTiles[0].text = "+" + burgers.ToString("N0");
        }

        void OnState(RunState s)
        {
            title.SetActive(s == RunState.Ready);
            // The Dash Riders menu is the home screen; free roam is a mode inside it, entered by choice.
            if (s != RunState.Ready && cityHub && cityHub.activeSelf) ExitCity();
            pauseButton.SetActive(s == RunState.Running);
            busted.SetActive(false);
            pause.SetActive(false);
            if (s != RunState.Running && revivePanel) revivePanel.SetActive(false);
            if (s != RunState.Running && couponPanel) { couponPanel.SetActive(false); couponTime = 0f; }
            skipHint.SetActive(s == RunState.Intro && ShowSkipHint);
            if (s == RunState.Ready || s == RunState.Busted) captionTimer = 0.01f;
            if (s == RunState.Running) { rewardsPanel.SetActive(false); districtPanel.SetActive(false); }
            if (s == RunState.Running) coachedHop = coachedSteer = coachedSlide = false;
            if (s == RunState.Busted) PlayerPrefs.SetInt("coached_runs", PlayerPrefs.GetInt("coached_runs", 0) + 1);
            if (s == RunState.Busted)
            {
                StartCoroutine(ShowBustedAfter(1.4f));
                var gm = GameManager.Instance;
                bustedScore.text = gm.Score.ToString("N0");
                string best = gm.NewBest ? "NEW BEST SCORE!" : $"Best {PlayerProfile.BestScore:N0}";
                var r = gm.LastRanks;
                bustedBest.text = r.today <= 3 ? $"{best}   ·   #{r.today} today" : best;
                bustedCoins.text = $"10% coupon: {Mathf.Min(PlayerProfile.CouponProgress, BurgerPrices.CouponThreshold):N0} / {BurgerPrices.CouponThreshold:N0}";
                var dash = DashRun.Instance;
                courseResult.text = string.IsNullOrEmpty(DashRun.EndReason) ? "RUN OVER" : DashRun.EndReason;
                courseResult.color = UiKit.Red;
                bustedRun.text = "";
                bustedTiles[0].text = "+" + gm.BurgersEarned.ToString("N0");
                bustedTiles[1].text = gm.NearMisses.ToString("N0");
                bustedTiles[2].text = dash ? dash.Revives.ToString() : "0";
                bustedTiles[3].text = gm.Distance.ToString("N0") + " m";
                var lines = new System.Text.StringBuilder();
                foreach (var m in Missions.Active) lines.AppendLine($"{m.Text}   {Mathf.Min(m.progress, m.target):N0}/{m.target:N0}");
                bustedMissions.text = lines.ToString().TrimEnd();
            }
            Refresh();
        }

        void Refresh()
        {
            if (!coinsLabel) return;
            coinsLabel.text = $"{PlayerProfile.Burgers:N0}";
            bestLabel.text = $"{PlayerProfile.BestScore:N0}";
            dailyBadge.transform.parent.gameObject.SetActive(PlayerProfile.CanClaimDaily);
            if (shopCoins) shopCoins.text = $"{PlayerProfile.Burgers:N0}";
            if (shopPanel && shopPanel.activeSelf) RefreshShop();
            if (missionsPanel && missionsPanel.activeSelf) RefreshMissions();
            RefreshCouponMeter();
        }

        void Toast(string msg)
        {
            toast.fontSize = Mathf.Clamp((int)(1350f / Mathf.Max(1, msg.Length)), 30, 64);
            toast.text = msg;
            toastBack.rectTransform.sizeDelta = new Vector2(Mathf.Clamp(msg.Length * toast.fontSize * .6f + 96f, 320f, 980f), 112f);
            toastBack.transform.SetAsLastSibling(); toast.transform.SetAsLastSibling();
            toastBack.gameObject.SetActive(true);
            toastTimer = 2f;
        }

        void Update()
        {
            float dt = Time.unscaledDeltaTime;
            if (UnityEngine.InputSystem.Keyboard.current?.escapeKey.wasPressedThisFrame == true)
            {
                if (revivePanel && revivePanel.activeSelf) DeclineRevive();
                else if (settings.activeSelf) CloseSettings();
                else if (rewardsPanel.activeSelf) { DemoRewards.Save(); rewardsPanel.SetActive(false); }
                else if (districtPanel.activeSelf) districtPanel.SetActive(false);
                else if (crewPanel.activeSelf) CloseCrew();
                else if (shopPanel.activeSelf) shopPanel.SetActive(false);
                else if (missionsPanel.activeSelf) missionsPanel.SetActive(false);
                else if (ranksPanel.activeSelf) ranksPanel.SetActive(false);
                else if (daily.activeSelf) daily.SetActive(false);
                else if (cityHub && cityHub.activeSelf) ExitCity();
                else if (pause.activeSelf) Resume();
                else Pause();
                return;
            }
            TickDashMenus(dt);
            TickChaseOverlays(dt);
            if (captionTimer > 0f)
            {
                captionTimer -= dt;
                captionAge += dt;
                float punch = Mathf.Clamp01(captionTimer * 4f); // fade out over the last quarter second
                captionTitle.transform.localScale = Vector3.one * (1f + Mathf.Max(0f, 0.15f - captionAge) * 3f);
                captionTitle.color = new Color(UiKit.Yellow.r, UiKit.Yellow.g, UiKit.Yellow.b, punch);
                captionSub.color = new Color(1f, 1f, 1f, punch);
                captionBack.color = new Color(.02f, .03f, .08f, .78f * punch);
                if (captionTimer <= 0f) { captionTitle.text = captionSub.text = ""; captionBack.gameObject.SetActive(false); }
            }
            if (popupTimer > 0f)
            {
                popupTimer -= dt;
                popup.transform.localScale = Vector3.one * (1f + Mathf.Max(0f, popupTimer - 0.7f) * 2.5f);
                if (popupBack) popupBack.transform.localScale = popup.transform.localScale;
                if (popupTimer <= 0f) { popup.text = ""; if (popupBack) popupBack.gameObject.SetActive(false); }
            }
            if (toastTimer > 0f)
            {
                toastTimer -= Time.unscaledDeltaTime;
                toast.transform.localScale = Vector3.one * (1f + Mathf.Max(0f, toastTimer - 1.7f) * 1.5f);
                toastBack.transform.localScale = toast.transform.localScale;
                if (toastTimer <= 0f) { toast.text = ""; toastBack.gameObject.SetActive(false); }
            }
            Coach();
        }

        // ---------- First-run coaching: the first two runs name the move the first time each kind of hurdle
        // comes up in the rider's lane (hop the low ones, steer round the ones that fill the lane).

        TrackSpawner coachTrack;
        RiderController coachRider;
        bool coachedHop, coachedSteer, coachedSlide;

        void Coach()
        {
            var gm = GameManager.Instance;
            if (gm.State != RunState.Running || gm.Paused || PlayerPrefs.GetInt("coached_runs", 0) >= 2) return;
            if (coachedHop && coachedSteer && coachedSlide) return;
            if (!coachTrack) coachTrack = FindFirstObjectByType<TrackSpawner>();
            if (!coachRider) coachRider = FindFirstObjectByType<RiderController>();
            if (!coachTrack || !coachRider) return;
            foreach (var o in coachTrack.Live)
            {
                if (!o || o.consumed || o.kind == TrackKind.Pickup || o.lane != coachRider.Lane) continue;
                float ahead = o.transform.position.z - gm.Distance;
                if (ahead < 6f || ahead > 26f) continue;
                if (o.kind == TrackKind.Low && !coachedHop) { coachedHop = true; Caption("SWIPE UP", "Hop over cones and barriers", 1.6f); }
                else if (o.kind == TrackKind.Block && !coachedSteer) { coachedSteer = true; Caption("SWIPE LEFT OR RIGHT", "Steer round roadworks, vans and riders", 1.8f); }
                // 18 Dec 2026: the slide was the one move never taught (overhead gates and bars).
                else if (o.kind == TrackKind.Overhead && !coachedSlide) { coachedSlide = true; Caption("SWIPE DOWN", "Slide under gates and bars", 1.6f); }
                return;
            }
        }

        /// For screenshot mode.
        public void Open(string panel)
        {
            if (panel == "districts") ShowDistricts();
            if (panel == "rewards") ShowRewards();
            if (panel == "daily") ShowDaily();
            if (panel == "settings") ShowSettings(title);
            if (panel == "crew") ShowCrew();
            if (panel == "shop") ShowShop();
            if (panel == "missions") ShowMissions();
            if (panel == "ranks") ShowRanks();
            if (panel == "pause") Pause();
            if (panel == "pause-settings") ShowSettings(pause);
            if (panel == "city") EnterCity();
            if (panel == "none")
            {
                daily.SetActive(false); settings.SetActive(false); CloseCrew();
                rewardsPanel.SetActive(false); districtPanel.SetActive(false);
                shopPanel.SetActive(false); missionsPanel.SetActive(false); ranksPanel.SetActive(false);
                if (cityHub && cityHub.activeSelf) ExitCity();
            }
        }
    }
}
