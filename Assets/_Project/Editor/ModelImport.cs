using System.Collections.Generic;
using System.IO;
using UnityEditor;
using UnityEngine;

namespace DallasDash.EditorTools
{
    /// Turns the generated asset-pack meshes (Art/Models/v4/*.glb, Hunyuan3D-2 + sheet projection) into game prefabs:
    /// sized to real-world metres, grounded at y=0, faced along the street, with the toon curved-world material.
    public static class ModelImport
    {
        const string ModelDir = "Assets/_Project/Art/Models/v4";
        const string PrefabDir = "Assets/_Project/Prefabs/Models";
        const string MatDir = "Assets/_Project/Materials/Models";

        /// Keep: the mesh is already in metres with its own pivot (posed riders: seat at the origin).
        public enum Fit { Height, Longest, Keep }

        public struct Spec
        {
            public float size;
            public Fit fit;
            /// Yaw applied after import. The models face +Z (away from the chase camera).
            public float yaw;
            /// Side-view sheets (rides) come in lengthwise along X; turn them to run along the street.
            public bool alongZ;
            public float outline;
            /// Stretched across the street to this width after fitting (0 = keep proportions).
            public float stretchX;
        }

        static readonly Dictionary<string, Spec> Specs = new()
        {
            ["ace"] = new Spec { size = 2.0f, outline = 0.009f },
            ["nova"] = new Spec { size = 1.95f, outline = 0.009f },
            ["bolt"] = new Spec { size = 1.9f, outline = 0.009f }, // approved sheet 04: two-wheel robot, a head shorter than Ace
            // Seated on the e-bike by models/pose_cyclist.py: already in metres in bike space.
            ["ace-ride"] = new Spec { fit = Fit.Keep, outline = 0.009f },
            ["nova-ride"] = new Spec { fit = Fit.Keep, outline = 0.009f },
            ["ace-run"] = new Spec { fit = Fit.Keep, outline = 0.009f },
            ["nova-run"] = new Spec { fit = Fit.Keep, outline = 0.009f },
            ["ebike"] = new Spec { fit = Fit.Keep },
            ["ebike-nova"] = new Spec { fit = Fit.Keep },
            // 4 Nov 2026: Ace's heavy hero kit and the police officer (models/ace_gear.py, make_police.py).
            ["ace-gear-ride"] = new Spec { fit = Fit.Keep },
            ["ace-gear-run"] = new Spec { fit = Fit.Keep },
            ["police-ride"] = new Spec { fit = Fit.Keep, outline = 0.009f },
            ["police-gear-ride"] = new Spec { fit = Fit.Keep },
            ["ebike-police"] = new Spec { fit = Fit.Keep },
            // Quaternius pedestrians, already in metres (models/make_people.py).
            ["people-male"] = new Spec { fit = Fit.Keep, outline = 0.008f },
            ["people-female"] = new Spec { fit = Fit.Keep, outline = 0.008f },
            // Approved hurdle sheets 06-08 (client, 19 Nov 2026), Hunyuan3D-2 from the sheets. Real-world sizes.
            // Vehicles face +Z (same way as the rider, seen from behind); roadside props turn to face the rider.
            ["h3-cone-row"] = new Spec { size = 2.0f, fit = Fit.Longest, yaw = 180f, outline = 0.01f },
            ["h3-water-barrier"] = new Spec { size = 1.9f, fit = Fit.Longest, yaw = 180f, outline = 0.01f },
            ["h3-cable-ramp"] = new Spec { size = 1.9f, fit = Fit.Longest, yaw = 90f, outline = 0.01f },
            ["h3-crate-pallet"] = new Spec { size = 1.0f, fit = Fit.Height, yaw = 180f, outline = 0.01f },
            ["h3-box-spill"] = new Spec { size = 1.8f, fit = Fit.Longest, yaw = 90f, outline = 0.01f },
            ["h3-planter"] = new Spec { size = 1.05f, fit = Fit.Height, yaw = 180f, outline = 0.01f },
            ["h3-van"] = new Spec { size = 4.9f, fit = Fit.Longest, outline = 0.012f },
            ["h3-taxi"] = new Spec { size = 4.5f, fit = Fit.Longest, outline = 0.012f },
            ["h3-garbage-truck"] = new Spec { size = 5.6f, fit = Fit.Longest, outline = 0.012f },
            ["h3-food-truck"] = new Spec { size = 5.0f, fit = Fit.Longest, alongZ = true, stretchX = 2.6f, outline = 0.012f },
            ["h3-delivery-pod"] = new Spec { size = 1.9f, fit = Fit.Height, outline = 0.012f },
            ["h3-scaffold"] = new Spec { size = 3.1f, fit = Fit.Height, yaw = 180f, outline = 0.01f },
            ["h3-scooter-row"] = new Spec { size = 2.1f, fit = Fit.Longest, yaw = 180f, outline = 0.01f },
            ["h3-manhole-works"] = new Spec { size = 2.6f, fit = Fit.Height, yaw = 180f, outline = 0.01f },
            ["h3-courier-ebike"] = new Spec { size = 1.9f, fit = Fit.Longest, alongZ = true, yaw = 180f, outline = 0.01f },
            ["h3-courier-kickscooter"] = new Spec { size = 1.7f, fit = Fit.Height, alongZ = true, yaw = 180f, outline = 0.01f },
            ["h3-slow-car"] = new Spec { size = 3.8f, fit = Fit.Longest, outline = 0.012f },
            ["h3-drone"] = new Spec { size = 1.5f, fit = Fit.Longest, yaw = 180f, outline = 0.01f },
            ["h3-street-sweeper"] = new Spec { size = 2.2f, fit = Fit.Longest, outline = 0.01f },
            ["neon-block-a"] = new Spec { fit = Fit.Keep },
            ["neon-block-b"] = new Spec { fit = Fit.Keep },
            ["skybridge"] = new Spec { fit = Fit.Keep },
            ["electric-board"] = new Spec { fit = Fit.Keep },
            ["glide-board"] = new Spec { fit = Fit.Keep },
            ["electric-pod"] = new Spec { fit = Fit.Keep },
            ["neon-hurdle"] = new Spec { fit = Fit.Keep },
            ["cargo-slide-gate"] = new Spec { fit = Fit.Keep },
            ["rooftop-apartment"] = new Spec { fit = Fit.Keep },
            ["skypark-tower"] = new Spec { fit = Fit.Keep },
            ["finn"] = new Spec { size = 1.7f, outline = 0.012f },
            ["finn-ride"] = new Spec { fit = Fit.Keep, outline = 0.012f },
            ["faye-ride"] = new Spec { fit = Fit.Keep, outline = 0.012f },
            // Generated from a back view, so the mesh's front is his back: turn him to ride along +Z.
            ["officer-riding"] = new Spec { size = 1.8f, fit = Fit.Longest, alongZ = true, yaw = 180f, outline = 0.012f },
            ["officer-standing"] = new Spec { size = 1.85f, outline = 0.012f },
            ["faye"] = new Spec { size = 1.65f, outline = 0.012f },
            ["fizz-11"] = new Spec { size = 1.5f, outline = 0.012f },
            ["bicycle"] = new Spec { size = 1.8f, fit = Fit.Longest, alongZ = true, yaw = 180f, outline = 0.01f },
            ["scooter"] = new Spec { size = 1.8f, fit = Fit.Longest, alongZ = true, yaw = 180f, outline = 0.01f },
            ["police-bicycle"] = new Spec { size = 1.8f, fit = Fit.Longest, alongZ = true, yaw = 180f, outline = 0.01f },
            ["wagyu-bacon-burger"] = new Spec { size = 0.9f, fit = Fit.Longest, yaw = 180f, outline = 0.008f },
            ["presents"] = new Spec { size = 1.0f, yaw = 180f, outline = 0.01f },
            ["cone"] = new Spec { size = 0.75f, yaw = 180f, outline = 0.01f },
            // A low A-frame barrier spanning the lane, so a hop clears it and the whole lane is visibly closed.
            ["roadworks-barrier"] = new Spec { size = 0.9f, yaw = 180f, outline = 0.01f, stretchX = 1.9f },
            ["tree-planter"] = new Spec { size = 3.2f, yaw = 180f, outline = 0.012f },
            ["shopper"] = new Spec { size = 1.7f, yaw = 180f, outline = 0.012f },
            ["reunion-tower"] = new Spec { size = 70f },
            ["margaret-hunt-hill-bridge"] = new Spec { size = 90f, fit = Fit.Longest },
            ["bank-of-america-plaza"] = new Spec { size = 85f },
            ["fountain-place"] = new Spec { size = 75f },
            ["omni-dallas"] = new Spec { size = 55f },
        };

        /// Prefab for a generated model, or null when that mesh isn't in the project yet.
        public static GameObject Get(string id)
        {
            string prefabPath = $"{PrefabDir}/{id}.prefab";
            var existing = AssetDatabase.LoadAssetAtPath<GameObject>(prefabPath);
            string source = SourcePath(id);
            var src = AssetDatabase.LoadAssetAtPath<GameObject>(source);
            if (!src) return existing;
            var newest = File.GetLastWriteTimeUtc(source);
            var self = File.GetLastWriteTimeUtc("Assets/_Project/Editor/ModelImport.cs");
            if (self > newest) newest = self;
            if (existing && File.GetLastWriteTimeUtc(prefabPath) > newest) return existing;
            return Build(id, src, Specs.TryGetValue(id, out var s) ? s : new Spec { size = 1f, fit = id.StartsWith("free-") ? Fit.Longest : Fit.Height });
        }

        static string SourcePath(string id)
        {
            string free = $"Assets/_Project/Art/Models/FreeAssets/{id}.glb";
            if (id.StartsWith("free-") && File.Exists(free)) return free;
            string dash = $"Assets/_Project/Art/Models/DashRiders/{id}.glb";
            return File.Exists(dash) ? dash : $"{ModelDir}/{id}.glb";
        }

        static GameObject Build(string id, GameObject src, Spec spec)
        {
            Directory.CreateDirectory(PrefabDir);
            Directory.CreateDirectory(MatDir);
            var toon = Shader.Find("FoodInc/ToonCurved");

            var root = new GameObject(id);
            var model = (GameObject)Object.Instantiate(src, root.transform);
            model.name = "Model";
            model.transform.localRotation = Quaternion.Euler(0f, spec.yaw, 0f);

            var b = Bounds(model);
            float k = 1f;
            if (spec.fit != Fit.Keep)
            {
                if (spec.alongZ && b.size.x > b.size.z)
                {
                    model.transform.localRotation = Quaternion.Euler(0f, spec.yaw + 90f, 0f);
                    b = Bounds(model);
                }
                float measure = spec.fit == Fit.Height ? b.size.y : Mathf.Max(b.size.x, b.size.y, b.size.z);
                k = spec.size / Mathf.Max(measure, 1e-4f);
                model.transform.localScale *= k;
                b = Bounds(model);
                if (spec.stretchX > 0f)
                {
                    // Scale whichever local axis lies across the street (world X): a model turned 90 degrees by
                    // alongZ has its own Z there.
                    var sc = model.transform.localScale;
                    float f = spec.stretchX / Mathf.Max(b.size.x, 1e-4f);
                    if (Mathf.Abs(model.transform.right.x) >= Mathf.Abs(model.transform.forward.x)) sc.x *= f; else sc.z *= f;
                    model.transform.localScale = sc;
                    b = Bounds(model);
                }
                model.transform.localPosition -= new Vector3(b.center.x, b.min.y, b.center.z);
            }

            int mi = 0;
            // A flat-coloured GLB (no embedded images, e.g. the 25 Nov 2026 Bolt) must not pick up an older baked map
            // of the same id, and keeps its authored colours (TextureKit leaves materials tagged DashAuthoredColour).
            bool glbImages = TextureBake.HasImages(SourcePath(id));
            foreach (var r in model.GetComponentsInChildren<Renderer>())
            {
                var mats = r.sharedMaterials;
                string importedSurface = mats.Length > 0 && mats[0] ? mats[0].name.ToLowerInvariant() : "";
                for (int i = 0; i < mats.Length; i++)
                {
                    string path = $"{MatDir}/{id}-{mi++}.mat";
                    var m = AssetDatabase.LoadAssetAtPath<Material>(path);
                    if (!m) { m = new Material(toon); AssetDatabase.CreateAsset(m, path); }
                    m.shader = toon;
                    // A compressed copy of the embedded image (TextureBake), not glTFast's raw RGBA32 one.
                    // Crew (Meshy, 9 Dec 2026): the ride/run variants are the standing mesh re-posed by pose_cyclist.py
                    // (same vertices and UVs), so they share the standing model's maps instead of baking three copies.
                    string crew = CrewBase(id);
                    string texGlb = crew != null ? SourcePath(crew) : SourcePath(id);
                    string texName = crew != null ? $"{crew}-{i}" : $"{id}-{mi - 1}";
                    Texture tex = TextureBake.FromGlb(texGlb, crew != null ? null : mats[i] ? mats[i].name : null, texName, crew != null || id == "police-ride" ? 2048 : spec.size > 20f || spec.fit == Fit.Keep || spec.size >= 1.5f ? 1024 : 512);
                    if (!tex) tex = BaseTexture(mats[i]);
                    // A texture baked in this same batch may still be importing: load it again by path.
                    if (tex && !AssetDatabase.Contains(tex)) tex = null;
                    if (!tex && glbImages) tex = AssetDatabase.LoadAssetAtPath<Texture2D>($"Assets/_Project/Art/Textures/Baked/{texName}.png");
                    // Baked high-to-low normal map (meshy_cleanup.py): folds and seams the 23k-triangle mesh no longer models.
                    var bump = crew != null ? TextureBake.NormalFromGlb(texGlb, texName + "-normal", 1024) : null;
                    if (m.HasProperty("_BumpMap")) { m.SetTexture("_BumpMap", bump); m.SetFloat("_BumpScale", bump ? 0.8f : 0f); }
                    m.SetTexture("_BaseMap", tex);
                    if (tex) { m.SetTextureScale("_BaseMap", Vector2.one); m.SetTextureOffset("_BaseMap", Vector2.zero); }
                    bool authored = TextureBake.Colors(SourcePath(id), mats[i] ? mats[i].name : null, out var glbColor, out var glbGlow);
                    m.SetColor("_BaseColor", authored ? glbColor : BaseColor(mats[i]));
                    m.SetOverrideTag("DashAuthoredColour", !tex && authored && !glbImages ? "1" : "");
                    m.SetFloat("_OutlineWidth", spec.outline);
                    bool architecture = id.StartsWith("neon-block") || id == "skybridge" || id.EndsWith("-board") || id == "electric-pod" || id.StartsWith("ebike") || id.Contains("-gear-");
                    m.SetFloat("_SurfaceStyle", 1f);
                    // Rider bodies are matte (hair, skin): at 0.3 the sky reflection turned Ace's hair silver on the title (11 Nov 2026).
                    // Bolt too (9 Dec 2026): as "architecture" (metallic 0.22, smoothness 0.6) his painted shell read as chrome.
                    bool riderBody = id is "ace" or "nova" or "bolt" or "ace-ride" or "nova-ride" or "ace-run" or "nova-run" or "police-ride";
                    m.SetFloat("_Smoothness", architecture ? 0.6f : riderBody ? 0.08f : 0.3f);
                    m.SetFloat("_Metallic", architecture ? 0.22f : 0f);
                    m.SetShaderPassEnabled("Outline", false);
                    string sourceName = mats[i] ? mats[i].name.ToLowerInvariant() : "";
                    bool neonTrim = sourceName.Contains("neon cyan") || sourceName.Contains("neon pink") || sourceName.Contains("headlight");
                    m.SetColor("_EmissionColor", authored && glbGlow.maxColorComponent > 0.01f ? glbGlow * 1.7f
                        : neonTrim ? (authored ? glbColor : BaseColor(mats[i])) * 1.7f : sourceName.Contains("warm interior") ? new Color(.8f, .55f, .3f) * .75f : Color.black);
                    bool hero = id is "ace-ride" or "ace-run" or "police-ride" || id.Contains("-gear-");
                    m.SetFloat("_RimStrength", hero ? 0.32f : 0f);
                    if (hero) m.SetFloat("_RimPower", 3.2f);
                    if (id is "ace" or "nova" or "ace-ride" or "nova-ride" or "ace-run" or "nova-run" or "police-ride") m.SetColor("_ShadeColor", new Color(0.9f, 0.9f, 0.96f));
                    EditorUtility.SetDirty(m);
                    mats[i] = m;
                }
                r.sharedMaterials = mats;
                bool structural = importedSurface.Contains("graphite") || importedSurface.Contains("stone") || importedSurface.Contains("titanium");
                r.shadowCastingMode = id.StartsWith("neon-block") && !structural ? UnityEngine.Rendering.ShadowCastingMode.Off : UnityEngine.Rendering.ShadowCastingMode.On;
            }

            if (id.StartsWith("neon-block")) CityLodBuilder.Attach(root, model);
            var prefab = PrefabUtility.SaveAsPrefabAsset(root, $"{PrefabDir}/{id}.prefab");
            Object.DestroyImmediate(root);
            Debug.Log($"[DallasDash] Model prefab {id}: scale {k:F3}, size {b.size}");
            return prefab;
        }

        /// The standing crew model whose maps a crew GLB uses (Ace, Nova, Bolt and the re-posed ride/run variants);
        /// null for everything else, including the police officer (his own Kaggle model, unchanged).
        static string CrewBase(string id) => id switch
        {
            "ace" or "ace-ride" or "ace-run" => "ace",
            "nova" or "nova-ride" or "nova-run" => "nova",
            "bolt" => "bolt",
            _ => null,
        };

        static Texture BaseTexture(Material m)
        {
            if (!m) return null;
            foreach (var p in new[] { "baseColorTexture", "_BaseMap", "_MainTex", "_BaseColorMap" })
                if (m.HasProperty(p) && m.GetTexture(p)) return m.GetTexture(p);
            return null;
        }

        static Color BaseColor(Material m)
        {
            if (!m) return Color.white;
            foreach (string property in new[] { "baseColorFactor", "_BaseColor", "_Color" })
                if (m.HasProperty(property)) return m.GetColor(property);
            return Color.white;
        }

        static Bounds Bounds(GameObject go)
        {
            var rs = go.GetComponentsInChildren<Renderer>();
            if (rs.Length == 0) return new Bounds(go.transform.position, Vector3.one);
            var b = rs[0].bounds;
            foreach (var r in rs) b.Encapsulate(r.bounds);
            return b;
        }
    }
}
