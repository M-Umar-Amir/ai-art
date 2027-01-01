using System;
using DallasDash.Core;
using DallasDash.Gameplay;
using UnityEngine;
using UnityEngine.UI;

namespace DallasDash.UI
{
    public partial class MenuUI
    {
        GameObject districtPanel, rewardsPanel;
        Text districtChip, badgeBalance, rewardsHint, pageText;
        readonly Text[] districtButtons = new Text[3];
        readonly Text[] couponCodes = new Text[3], couponStates = new Text[3];
        readonly Button[] couponRedeem = new Button[3], couponCopy = new Button[3];
        readonly GameObject[] couponRows = new GameObject[3];
        int rewardsPage;
        Image rewardsFill;
        GameObject rewardsEmpty;
        Button pagePrev, pageNext;
        float rewardsRefresh;
        void BuildDashMenus(Transform root)
        {
            UiKit.Label(title.transform, "FOOD INC  /  POWERED BY PAGE STUDIO INC.", 24, new Vector2(0, -912), new Vector2(1040, 40), UiKit.Muted);
            // One map (client, 4 Nov 2026): no district picker. The coupon meter and the rewards wallet sit
            // above the tile row.
            BuildCouponMeter(title.transform);

            districtPanel = UiKit.Shade(root, "Districts").gameObject;
            var p = UiKit.FancyCard(districtPanel.transform, Vector2.zero, new Vector2(1040, 1660), UiKit.Teal).transform;
            UiKit.Header(p, "CHOOSE YOUR DISTRICT", 710, UiKit.Teal, 66, 940);
            string[] blurbs = { "Neon blocks, cross traffic, street food.\nRamp onto the rooftops; run the building walls on foot.", "Rooftop gardens above Dash City.\nJump the gaps and chase sky deliveries.", "Light installations, music and food stalls.\nSlide under the stage trusses on the beat." };
            for (int i = 0; i < 1; i++)
            {
                int index = i;
                var card = UiKit.Panel(p, "District " + i, new Vector2(0, 430 - i * 440), new Vector2(940, 390), new Color(0.09f, 0.13f, 0.25f));
                UiKit.Label(card.transform, "0" + (i + 1) + "  " + DashRun.DistrictNames[i], 48, new Vector2(0, 125), new Vector2(890, 75), DashCity.Accent(i));
                UiKit.Label(card.transform, blurbs[i], 34, new Vector2(0, 22), new Vector2(890, 105), UiKit.Cream);
                districtButtons[i] = UiKit.Button(card.transform, "SELECT", new Vector2(0, -105), new Vector2(710, 105), UiKit.Blue, () => PickDistrict(index), 38).GetComponentInChildren<Text>();
            }
            UiKit.Button(p, "X", new Vector2(450, 740), new Vector2(105, 105), UiKit.Red, () => districtPanel.SetActive(false), 50);
            districtPanel.SetActive(false);

            rewardsPanel = UiKit.Shade(root, "FOOD INC demo wallet").gameObject;
            var r = UiKit.FancyCard(rewardsPanel.transform, Vector2.zero, new Vector2(1040, 1680), UiKit.Gold).transform;
            UiKit.Header(r, "REWARDS", 740, UiKit.Gold, 84, 800);
            badgeBalance = UiKit.Label(r, "", 36, new Vector2(0, 608), new Vector2(920, 56), Color.white, TextAnchor.MiddleLeft);
            var progressTrack = UiKit.Panel(r, "Coupon track", new Vector2(0, 552), new Vector2(920, 20), new Color(1, 1, 1, .14f));
            progressTrack.raycastTarget = false;
            rewardsFill = UiKit.Panel(progressTrack.transform, "Fill", Vector2.zero, new Vector2(920, 20), UiKit.Gold);
            rewardsFill.raycastTarget = false;
            rewardsFill.rectTransform.pivot = new Vector2(0, .5f);
            rewardsFill.rectTransform.anchoredPosition = new Vector2(-460, 0);
            UiKit.Label(r, "Collect 100,000 burgers and a 10% coupon appears on the road.\nRide into it to win it. Miss it and the count starts again.", 32, new Vector2(0, 462), new Vector2(920, 104), UiKit.Cream, TextAnchor.MiddleLeft);
            rewardsEmpty = UiKit.Panel(r, "No coupons", new Vector2(0, -10), new Vector2(920, 720), new Color(0.09f, 0.13f, 0.25f)).gameObject;
            UiKit.Icon(rewardsEmpty.transform, "ticket", new Vector2(0, 90), 220);
            UiKit.Label(rewardsEmpty.transform, "No coupons yet", 48, new Vector2(0, -80), new Vector2(840, 72), Color.white);
            UiKit.Label(rewardsEmpty.transform, "The ones you win are kept here, ready to use.", 32, new Vector2(0, -148), new Vector2(840, 56), UiKit.Cream);
            for (int i = 0; i < 3; i++)
            {
                int row = i;
                var card = UiKit.Panel(r, "Coupon " + i, new Vector2(0, 240 - i * 288), new Vector2(920, 272), new Color(0.09f, 0.13f, 0.25f));
                couponRows[i] = card.gameObject;
                couponCodes[i] = UiKit.Label(card.transform, "", 28, new Vector2(0, 76), new Vector2(872, 80), Color.white);
                couponStates[i] = UiKit.Label(card.transform, "", 30, new Vector2(0, 8), new Vector2(872, 48), UiKit.Yellow);
                couponCopy[i] = UiKit.Button(card.transform, "COPY CODE", new Vector2(-222, -76), new Vector2(428, 96), UiKit.Blue, () => CopyCoupon(row), 34);
                couponRedeem[i] = UiKit.Button(card.transform, "MARK AS USED", new Vector2(222, -76), new Vector2(428, 96), UiKit.Green, () => RedeemCoupon(row), 34);
            }
            rewardsHint = UiKit.Label(r, "", 32, new Vector2(0, -512), new Vector2(920, 56), UiKit.Cream);
            pagePrev = UiKit.Button(r, "<", new Vector2(-345, -620), new Vector2(155, 96), UiKit.Blue, () => { rewardsPage = Mathf.Max(0, rewardsPage - 1); RefreshRewards(); }, 44);
            pageNext = UiKit.Button(r, ">", new Vector2(345, -620), new Vector2(155, 96), UiKit.Blue, () => { rewardsPage = Mathf.Min(Mathf.Max(0, (DemoRewards.Ledger.coupons.Count - 1) / 3), rewardsPage + 1); RefreshRewards(); }, 44);
            pageText = UiKit.Label(r, "", 34, new Vector2(0, -620), new Vector2(420, 72), Color.white);
            UiKit.Label(r, "Each code works once, within 24 hours.\nPreview version: store checkout is not connected yet.", 28, new Vector2(0, -752), new Vector2(920, 80), UiKit.Muted);
            UiKit.Button(r, "X", new Vector2(460, 780), new Vector2(105, 105), UiKit.Red, () => { DemoRewards.Save(); rewardsPanel.SetActive(false); }, 50);
            rewardsPanel.SetActive(false);
            BuildCityHub(root);
        }
        void ShowDistricts()
        {
            districtPanel.SetActive(false); // one map only
        }
        void PickDistrict(int i)
        {
            FindFirstObjectByType<TrackSpawner>()?.RefreshDistrict();
            districtPanel.SetActive(false);
        }
        void ShowRewards() { rewardsPage = 0; rewardsPanel.SetActive(true); RefreshRewards(); }
        // ---- The coupon meter on the home screen: how far to the next on-track 10% coupon.
        Image couponMeterFill;
        Text couponMeterText;
        void BuildCouponMeter(Transform t)
        {
            // One card: progress to the 10% coupon, and a tap opens the rewards wallet (11 Nov 2026 UI pass).
            var button = UiKit.Button(t, "", new Vector2(0, -300), new Vector2(900, 112), new Color(.07f, .09f, .18f), ShowRewards, 30);
            var bar = button.transform.Find("Face");
            UiKit.Icon(bar, "ticket", new Vector2(-396, 0), 60);
            couponMeterText = UiKit.Label(bar, "", 30, new Vector2(0, 18), new Vector2(680, 44), Color.white, TextAnchor.MiddleLeft);
            UiKit.Label(bar, "REWARDS  >", 28, new Vector2(345, 18), new Vector2(180, 40), UiKit.Gold, TextAnchor.MiddleRight);
            var track = UiKit.Panel(bar, "Track", new Vector2(30, -24), new Vector2(760, 12), new Color(1, 1, 1, .14f));
            track.raycastTarget = false;
            couponMeterFill = UiKit.Panel(track.transform, "Fill", Vector2.zero, new Vector2(760, 12), UiKit.Gold);
            couponMeterFill.raycastTarget = false;
            couponMeterFill.rectTransform.pivot = new Vector2(0, .5f);
            couponMeterFill.rectTransform.anchoredPosition = new Vector2(-380, 0);
            RefreshCouponMeter();
        }
        void RefreshCouponMeter()
        {
            if (!couponMeterText) return;
            int have = Mathf.Min(PlayerProfile.CouponProgress, BurgerPrices.CouponThreshold);
            couponMeterText.text = have >= BurgerPrices.CouponThreshold ? "10% COUPON READY on your next run"
                : $"10% COUPON   {have:N0} / {BurgerPrices.CouponThreshold:N0}";
            couponMeterFill.rectTransform.localScale = new Vector3(have / (float)BurgerPrices.CouponThreshold, 1f, 1f);
        }
        DemoCoupon CouponAt(int row)
        {
            int i = rewardsPage * 3 + row;
            return i < DemoRewards.Ledger.coupons.Count ? DemoRewards.Ledger.coupons[i] : null;
        }
        void CopyCoupon(int row)
        {
            var c = CouponAt(row); if (c == null) return;
            GUIUtility.systemCopyBuffer = c.code; rewardsHint.text = "Coupon copied.";
        }
        void RedeemCoupon(int row)
        {
            var c = CouponAt(row); if (c == null) return;
            string result = DemoRewards.Redeem(c.code);
            rewardsHint.text = result == "REDEEMED" ? "Coupon marked as used." : "This coupon cannot be used: " + result.ToLowerInvariant();
            RefreshRewards();
        }
        void RefreshRewards()
        {
            badgeBalance.text = $"10% coupon: {Mathf.Min(PlayerProfile.CouponProgress, BurgerPrices.CouponThreshold):N0} / {BurgerPrices.CouponThreshold:N0}";
            var now = DateTime.UtcNow;
            for (int i = 0; i < 3; i++)
            {
                var c = CouponAt(i); couponRows[i].SetActive(c != null); if (c == null) continue;
                int split = (c.code.Length + 1) / 2;
                couponCodes[i].text = c.code.Substring(0, split) + "\n" + c.code.Substring(split);
                string status = DemoRewards.Status(c);
                var left = TimeSpan.FromTicks(Math.Max(0L, c.expiresUtcTicks - DemoRewards.Ledger.latestUtcTicks));
                couponStates[i].text = status == "ACTIVE" ? $"{(int)left.TotalHours:00}:{left.Minutes:00}:{left.Seconds:00} left to use it" : status;
                couponRedeem[i].interactable = status == "ACTIVE";
                couponCopy[i].interactable = status == "ACTIVE";
            }
            int count = DemoRewards.Ledger.coupons.Count;
            bool pages = count > 3;
            pageText.text = pages ? $"{rewardsPage + 1} / {(count + 2) / 3}" : "";
            pagePrev.gameObject.SetActive(pages); pageNext.gameObject.SetActive(pages);
            rewardsEmpty.SetActive(count == 0);
            rewardsFill.rectTransform.localScale = new Vector3(Mathf.Clamp01(PlayerProfile.CouponProgress / (float)BurgerPrices.CouponThreshold), 1f, 1f);
        }
        void TickDashMenus(float dt)
        {
            UpdateCityDirectory(dt);
            if (!rewardsPanel || !rewardsPanel.activeSelf) return;
            rewardsRefresh -= dt;
            if (rewardsRefresh > 0f) return;
            rewardsRefresh = 1f; RefreshRewards();
        }
    }
}
