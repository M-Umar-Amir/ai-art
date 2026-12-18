using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;
using DallasDash.Gameplay;

namespace DallasDash.Core
{
    /// Applies the settings menu: graphics tier (render scale, shadows, anti-aliasing, post effects)
    /// and audio (volume slider and mute). Called at startup and whenever a setting changes.
    public static class GameSettings
    {
        public static readonly string[] TierNames = { "Low", "Medium", "High" };

        static bool argsRead;
        /// "-phone" on the PC build: use the phone picture settings (not the 30 fps cap) so a benchmark can compare.
        static bool simulatePhone;

        public static void ApplyAll()
        {
            // Benchmarks: "-gfx 0" runs the PC build on the Low tier to compare against a phone's settings.
            if (!argsRead)
            {
                argsRead = true;
                var args = System.Environment.GetCommandLineArgs();
                for (int i = 0; i + 1 < args.Length; i++)
                    if (args[i] == "-gfx" && int.TryParse(args[i + 1], out int g)) PlayerProfile.Graphics = g;
                simulatePhone = System.Array.IndexOf(args, "-phone") >= 0;
            }
            ApplyGraphics();
            ApplyAudio();
        }

        /// Mute is the master switch; the music and effects levels are applied by GameFeel to each source.
        public static void ApplyAudio() => AudioListener.volume = PlayerProfile.Muted ? 0f : 1f;

        public static void ApplyGraphics()
        {
            int tier = PlayerProfile.Graphics;
            if (GraphicsSettings.currentRenderPipeline is UniversalRenderPipelineAsset urp)
            {
                bool sharedGpu = SystemInfo.graphicsDeviceName.Contains("Intel(R) HD") || SystemInfo.graphicsDeviceName.Contains("UHD");
                bool phone = Application.isMobilePlatform || simulatePhone;
                // Phones (18 Dec 2026, Redmi 13 test): fewer pixels, no HDR buffer, fewer per-pixel lights on Low/Medium.
                urp.renderScale = tier switch { 0 => phone ? 0.6f : 0.7f, 1 => phone ? 0.75f : 0.85f, _ => sharedGpu ? 0.85f : 1f };
                urp.msaaSampleCount = tier == 2 ? 2 : 1;
                urp.shadowCascadeCount = tier == 2 ? 2 : 1;
                urp.shadowDistance = tier switch { 0 => 0f, 1 => phone ? 24f : 32f, _ => 65f };
                urp.mainLightShadowmapResolution = tier == 2 ? 2048 : 1024;
                urp.supportsHDR = tier == 2 || !phone;
                urp.maxAdditionalLightsCount = tier switch { 0 => 2, 1 => 4, _ => 8 };
            }
            DetailCull.RangeNow = tier == 0 ? 42f : DetailCull.Range;
            QualitySettings.lodBias = tier switch { 0 => 0.6f, 1 => 0.85f, _ => 1f };

            var sun = RenderSettings.sun;
            if (!sun)
                foreach (var l in Object.FindObjectsByType<Light>(FindObjectsSortMode.None))
                    if (l.type == LightType.Directional) { sun = l; break; }
            if (sun) sun.shadows = tier switch { 0 => LightShadows.None, 1 => LightShadows.Hard, _ => LightShadows.Soft };

            foreach (var cam in Object.FindObjectsByType<Camera>(FindObjectsInactive.Include, FindObjectsSortMode.None))
            {
                if (cam.targetTexture) continue;
                if (cam.TryGetComponent<UniversalAdditionalCameraData>(out var data))
                {
                    data.renderPostProcessing = tier > 0;
                    // High uses SMAA (crisper edges on the bikes and signs than FXAA); Medium keeps the cheap FXAA.
                    data.antialiasing = tier == 2 ? AntialiasingMode.SubpixelMorphologicalAntiAliasing : tier > 0 ? AntialiasingMode.FastApproximateAntialiasing : AntialiasingMode.None;
                    if (tier == 2) data.antialiasingQuality = AntialiasingQuality.High;
                }
                cam.farClipPlane = 240f;
            }
            RenderSettings.fogStartDistance = 70f;
            RenderSettings.fogEndDistance = 250f;
            QualitySettings.vSyncCount = 0;
            // Low on a phone holds a steady 30 instead of swinging between 20 and 40 (less heat, less throttling).
            Application.targetFrameRate = tier == 0 && Application.isMobilePlatform ? 30 : 60;
        }
    }
}
