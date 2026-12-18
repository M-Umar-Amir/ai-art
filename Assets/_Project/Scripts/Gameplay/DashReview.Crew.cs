using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Text;
using DallasDash.Core;
using DallasDash.UI;
using UnityEngine;
using UnityEngine.Rendering;

namespace DallasDash.Gameplay
{
    /// Crew check (-dash-crewcheck <dir>, 9 Dec 2026, Meshy crew). For Ace, Nova and Bolt in turn: the crew carousel,
    /// riding, the crash, on foot and the results card are captured, and each rider is checked:
    ///   * materials: a baked base map (never a TextureKit tile, never missing), texture transform 1/0, size <= 2K;
    ///   * colour: the rider is rendered alone (in game light, black backdrop) and its own pixels are measured, so
    ///     an "all silver" crew (no map, a fallback tile, or a wrong UV transform) fails instead of shipping;
    ///   * the ride and run slots carry their pose morphs (pedalling, running stride);
    ///   * frame time while riding, mesh and texture sizes.
    /// Results: crewcheck.txt in the output folder. Visible window (client rule: bot runs are watched).
    public partial class DashReview
    {
        bool crewCheck;
        readonly StringBuilder crewLog = new();
        readonly List<string> crewFailures = new();

        IEnumerator CrewCheck()
        {
            PlayerPrefs.SetInt("coached_runs", 2);
            BurgerPrices.UnlockAllForReview();
            for (int i = 0; i < 3; i++) PlayerPrefs.SetInt("dash_outfit_" + i, 0);
            PlayerProfile.Burgers = 20;
            DashRun.AutoDeclineRevive = true;
            yield return new WaitForSeconds(2f);
            var menu = MenuUI.Instance; var gm = GameManager.Instance; var run = DashRun.Instance;
            var track = FindFirstObjectByType<TrackSpawner>(); var rider = FindFirstObjectByType<RiderController>();
            var look = FindFirstObjectByType<RiderLook>();
            Check(menu && gm && run && track && rider && look, "crew check scene dependencies");
            typeof(MenuUI).GetMethod("ExitCity", BindingFlags.Instance | BindingFlags.NonPublic)?.Invoke(menu, null);
            menu.Open("none"); track.RefreshDistrict();
            for (int f = 0; f < 60; f++) yield return null;
            crewLog.AppendLine($"device {SystemInfo.graphicsDeviceName} | {Screen.width}x{Screen.height} | quality {QualitySettings.names[QualitySettings.GetQualityLevel()]}");

            // 18 Dec 2026: Ace only in version 1. Pass 0..CrewCount-1 = riders in their own kit; with one rider a second
            // pass shoots Ace in the ION outfit (presentation "skins" page). Colour checks run on the default kit only.
            int originalOutfit = DashInventory.Outfit(0);
            int passes = PlayerProfile.CrewCount > 1 ? PlayerProfile.CrewCount : 2;
            for (int pass = 0; pass < passes; pass++)
            {
                bool ion = PlayerProfile.CrewCount == 1 && pass == 1;
                int who = ion ? 0 : pass;
                PlayerPrefs.SetInt("dash_outfit_" + who, ion ? 1 : 0);
                string name = DashRun.CrewNames[who].ToLowerInvariant() + (ion ? "-ion" : "");
                PlayerProfile.Character = who; look.Apply(who, true);
                AuditSlot(name + " ride", look.seated[who], who < 2 ? "Pedal180" : null);
                if (who < 2) AuditSlot(name + " on foot", look.standing[who], "Run180");

                menu.Open("crew"); yield return new WaitForSecondsRealtime(0.8f);
                yield return Shot(name + "-crew"); menu.Open("none");

                UnityEngine.Random.InitState(7421 + who);
                RiderInput.Override = () => Autopilot.Steer(track, rider);
                gm.StartRun();
                for (int guard = 0; gm.State != RunState.Running && guard < 600; guard++) yield return null;
                Check(gm.State == RunState.Running, name + " run starts");
                // Ride: frame times over 2 s of autopilot (before the first cross-traffic junction).
                float worst = 0f, sum = 0f; int frames = 0; float until = Time.realtimeSinceStartup + 2f;
                while (Time.realtimeSinceStartup < until && gm.State == RunState.Running && !run.OnFoot)
                {
                    yield return null; frames++; sum += Time.unscaledDeltaTime; worst = Mathf.Max(worst, Time.unscaledDeltaTime);
                }
                crewLog.AppendLine($"{name} ride: {frames} frames, avg {1000f * sum / Mathf.Max(frames, 1):F1} ms, worst {1000f * worst:F1} ms");
                Check(look.seated[who].activeInHierarchy, name + " rides (seated slot active)");
                if (!ion) RiderColour(name + " ride", look.seated[who], who);
                yield return Shot(name + "-ride");

                // Crash: Ace and Nova come off the e-bike and run; Bolt staggers on his wheels.
                if (DashRun.RidesOwnWheels) run.Crash(); else { run.KnockOffBike(); run.PoliceGains(DashRun.CrashOnBike); }
                yield return new WaitForSeconds(0.3f);
                yield return Shot(name + "-crash");
                if (!DashRun.RidesOwnWheels)
                {
                    yield return new WaitForSeconds(1.2f);
                    Check(run.OnFoot && look.standing[who].activeInHierarchy, name + " runs on foot after the crash");
                    if (!ion) RiderColour(name + " on foot", look.standing[who], who);
                    yield return Shot(name + "-on-foot");
                }

                // Caught: the bust and the results card.
                run.PoliceGains(1000f);
                for (int guard = 0; gm.State == RunState.Running && guard < 240; guard++) { yield return null; run.PoliceGains(1000f); }
                yield return new WaitForSecondsRealtime(3.2f);
                yield return Shot(name + "-results");
                RiderInput.Override = null;
                gm.ToMenu(); yield return new WaitForSecondsRealtime(1f);
            }

            PlayerProfile.Character = 0;
            PlayerPrefs.SetInt("dash_outfit_0", originalOutfit);
            File.WriteAllText(Path.Combine(output, "crewcheck.txt"), crewLog.ToString() +
                (crewFailures.Count == 0 ? "CREW CHECK PASS\n" : "CREW CHECK FAIL\n" + string.Join("\n", crewFailures) + "\n"));
            Check(crewFailures.Count == 0, "crew check: " + string.Join("; ", crewFailures));
            File.WriteAllText(Path.Combine(output, "review-pass.txt"), $"crew check PASS, {assertions} assertions\n");
            Restore(); yield return new WaitForSecondsRealtime(0.3f); Application.Quit(0);
        }

        void CrewFail(string message) { crewFailures.Add(message); crewLog.AppendLine("  FAIL " + message); Debug.LogError("[CrewCheck] FAIL " + message); }

        /// Materials, maps and morphs of one crew slot (the "Rider" body only, not the e-bike under it).
        void AuditSlot(string label, GameObject slot, string morph)
        {
            if (!slot) { CrewFail(label + ": slot missing"); return; }
            var body = slot.transform.Find("Rider");
            var renderers = (body ? body.gameObject : slot).GetComponentsInChildren<Renderer>(true);
            int tris = 0, verts = 0;
            bool hasMorph = morph == null;
            foreach (var r in renderers)
            {
                Mesh mesh = r is SkinnedMeshRenderer s ? s.sharedMesh : r.GetComponent<MeshFilter>() ? r.GetComponent<MeshFilter>().sharedMesh : null;
                if (mesh)
                {
                    verts += mesh.vertexCount;
                    for (int sm = 0; sm < mesh.subMeshCount; sm++) tris += (int)mesh.GetIndexCount(sm) / 3;
                    if (morph != null && mesh.GetBlendShapeIndex(morph) >= 0) hasMorph = true;
                }
                foreach (var m in r.sharedMaterials)
                {
                    if (!m) { CrewFail(label + ": empty material slot on " + r.name); continue; }
                    var tex = m.HasProperty("_BaseMap") ? m.GetTexture("_BaseMap") : null;
                    var bump = m.HasProperty("_BumpMap") ? m.GetTexture("_BumpMap") : null;
                    var st = m.HasProperty("_BaseMap") ? new Vector4(m.GetTextureScale("_BaseMap").x, m.GetTextureScale("_BaseMap").y, m.GetTextureOffset("_BaseMap").x, m.GetTextureOffset("_BaseMap").y) : Vector4.zero;
                    crewLog.AppendLine($"{label}: {r.name} mat {m.name} shader {m.shader.name} base {(tex ? $"{tex.name} {tex.width}x{tex.height} {(tex is Texture2D t2 ? t2.format.ToString() : "?")}" : "NONE")} st {st} bump {(bump ? $"{bump.name} {bump.width}" : "none")} metallic {(m.HasProperty("_Metallic") ? m.GetFloat("_Metallic") : -1):F2} smooth {(m.HasProperty("_Smoothness") ? m.GetFloat("_Smoothness") : -1):F2}");
                    if (!tex) CrewFail(label + ": no base map on " + m.name + " (would render flat / silver)");
                    else
                    {
                        string n = tex.name.ToLowerInvariant();
                        if (!(n.StartsWith("ace") || n.StartsWith("nova") || n.StartsWith("bolt"))) CrewFail(label + ": base map is not the rider's own (" + tex.name + ", a TextureKit tile?)");
                        if (tex.width > 2048) CrewFail(label + ": base map larger than 2K: " + tex.width);
                    }
                    if (st != new Vector4(1, 1, 0, 0)) CrewFail(label + ": base map transform is not identity " + st);
                    if (m.HasProperty("_Metallic") && m.GetFloat("_Metallic") > 0.05f) CrewFail(label + ": metallic rider material " + m.name);
                }
            }
            crewLog.AppendLine($"{label}: renderers {renderers.Length}, {tris} tris, {verts} verts, morph {morph ?? "-"} {(hasMorph ? "ok" : "MISSING")}");
            if (!hasMorph) CrewFail(label + ": pose morph missing: " + morph);
            if (tris > 26000) CrewFail(label + ": over the 25k triangle budget: " + tris);
        }

        /// Renders the rider alone (its own layer, black backdrop, in the game camera and light) and measures
        /// its pixels: colourful share, "silver" share (grey and bright) and, for Bolt, his yellow panels.
        void RiderColour(string label, GameObject slot, int who)
        {
            var cam = Camera.main;
            var body = slot ? slot.transform.Find("Rider") : null;
            if (!cam || !body) { CrewFail(label + ": no camera or rider body for the colour check"); return; }
            const int layer = 30, w = 360, h = 640;
            var transforms = body.GetComponentsInChildren<Transform>(true);
            var layers = new int[transforms.Length];
            for (int i = 0; i < transforms.Length; i++) { layers[i] = transforms[i].gameObject.layer; transforms[i].gameObject.layer = layer; }
            int mask = cam.cullingMask; var flags = cam.clearFlags; var bg = cam.backgroundColor;
            cam.cullingMask = 1 << layer; cam.clearFlags = CameraClearFlags.SolidColor; cam.backgroundColor = Color.black;
            var rt = RenderTexture.GetTemporary(w, h, 24, RenderTextureFormat.ARGB32);
            RenderPipeline.SubmitRenderRequest(cam, new RenderPipeline.StandardRequest { destination = rt });
            var tex = new Texture2D(w, h, TextureFormat.RGB24, false);
            var previous = RenderTexture.active; RenderTexture.active = rt;
            tex.ReadPixels(new Rect(0, 0, w, h), 0, 0); tex.Apply(); RenderTexture.active = previous;
            RenderTexture.ReleaseTemporary(rt);
            cam.cullingMask = mask; cam.clearFlags = flags; cam.backgroundColor = bg;
            for (int i = 0; i < transforms.Length; i++) transforms[i].gameObject.layer = layers[i];

            var px = tex.GetPixels32(); Destroy(tex);
            int count = 0, colourful = 0, silver = 0, yellow = 0; float satSum = 0f;
            foreach (var c in px)
            {
                int max = Mathf.Max(c.r, Mathf.Max(c.g, c.b)), min = Mathf.Min(c.r, Mathf.Min(c.g, c.b));
                if (max < 14) continue; // backdrop
                count++;
                Color.RGBToHSV(c, out float hue, out float sat, out float val);
                satSum += sat;
                if (sat > 0.35f && val > 0.15f) colourful++;
                if (sat < 0.12f && val > 0.45f) silver++;
                if (hue > 0.08f && hue < 0.18f && sat > 0.4f && val > 0.35f) yellow++;
            }
            float n = Mathf.Max(count, 1);
            crewLog.AppendLine($"{label} colour: {count} px, mean saturation {satSum / n:F2}, colourful {colourful / n:P0}, silver {silver / n:P0}, yellow/orange {yellow / n:P0}");
            if (count < 400) { CrewFail(label + ": rider barely on screen for the colour check (" + count + " px)"); return; }
            // Bolt's approved shell is light grey with yellow panels (about 25% grey-bright, 22% yellow in the flat
            // turnaround), so he gets a looser grey limit and must show his yellow; Ace and Nova are mostly colour.
            if (silver / n > (who == 2 ? 0.55f : 0.35f)) CrewFail(label + $": reads silver ({silver / n:P0} grey-bright pixels)");
            if (who == 2) { if (yellow / n < 0.08f) CrewFail(label + $": Bolt's yellow panels missing ({yellow / n:P0})"); }
            else if (colourful / n < 0.12f) CrewFail(label + $": too little colour ({colourful / n:P0} colourful pixels)");
        }
    }
}
