using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using UnityEditor;
using UnityEngine;

namespace DallasDash.EditorTools
{
    /// The textures glTFast imports from a .glb are uncompressed RGBA32 sub-assets with no import settings:
    /// 2048 x 2048 each, 22 MB apiece with mips, 368 MB across the models, which is most of the build and far too
    /// much GPU memory for a mid-range phone. This copies each embedded image out of the .glb as its own file
    /// (the bytes are already a PNG or JPEG, so it works headless with no GPU) and gives it real import settings:
    /// ASTC 6x6 on Android and iOS (about 0.6 MB at 1024 with mips), BC compression on desktop.
    public static class TextureBake
    {
        const string Dir = "Assets/_Project/Art/Textures/Baked";

        [Serializable] class Glb { public Image[] images; public View[] bufferViews; public Tex[] textures; public Mat[] materials; }
        [Serializable] class Image { public int bufferView = -1; public string mimeType; public string name; }
        [Serializable] class View { public int byteOffset; public int byteLength; }
        [Serializable] class Tex { public int source = -1; }
        [Serializable] class Mat { public string name; public Pbr pbrMetallicRoughness; public float[] emissiveFactor; public TexRef normalTexture; }
        [Serializable] class Pbr { public TexRef baseColorTexture; public float[] baseColorFactor; }
        [Serializable] class TexRef { public int index = -1; }

        static readonly Dictionary<string, (Glb json, byte[] bytes, int bin)> cache = new();

        static (Glb json, byte[] bytes, int bin) Load(string glbPath)
        {
            if (cache.TryGetValue(glbPath, out var hit)) return hit;
            var bytes = File.ReadAllBytes(glbPath);
            int len = BitConverter.ToInt32(bytes, 12);
            var json = JsonUtility.FromJson<Glb>(Encoding.UTF8.GetString(bytes, 20, len));
            var r = (json, bytes, 20 + len + 8);
            cache[glbPath] = r;
            return r;
        }

        /// Base colour and emission of a material straight from the .glb JSON: reading them back off glTFast's
        /// imported materials is unreliable in a batch import (they came back white for authored props).
        /// True when the GLB embeds any image (a painted model); false for a flat-coloured one such as the 25 Nov
        /// 2026 Bolt, whose materials are authored colours only.
        public static bool HasImages(string glbPath)
        {
            if (!File.Exists(glbPath)) return false;
            var g = Load(glbPath).json;
            return g.images != null && g.images.Length > 0;
        }

        public static bool Colors(string glbPath, string material, out Color baseColor, out Color emissive)
        {
            baseColor = Color.white; emissive = Color.black;
            if (!File.Exists(glbPath) || string.IsNullOrEmpty(material)) return false;
            var g = Load(glbPath).json;
            if (g.materials == null) return false;
            foreach (var m in g.materials)
            {
                if (m.name != material) continue;
                var f = m.pbrMetallicRoughness?.baseColorFactor;
                if (f != null && f.Length >= 3) baseColor = new Color(f[0], f[1], f[2], f.Length > 3 ? f[3] : 1f);
                if (m.emissiveFactor != null && m.emissiveFactor.Length >= 3) emissive = new Color(m.emissiveFactor[0], m.emissiveFactor[1], m.emissiveFactor[2]);
                return true;
            }
            return false;
        }

        /// The embedded image used as the base colour of the glTF material called `material` (or the first image
        /// when there's no name match), as a compressed texture asset no larger than maxSize.
        public static Texture2D FromGlb(string glbPath, string material, string name, int maxSize)
        {
            if (!File.Exists(glbPath)) return null;
            var (g, bytes, bin) = Load(glbPath);
            if (g.images == null || g.images.Length == 0) return null;
            int image = -1;
            if (!string.IsNullOrEmpty(material) && g.materials != null)
                foreach (var m in g.materials)
                    if (m.name == material)
                    {
                        if (m.pbrMetallicRoughness?.baseColorTexture == null || m.pbrMetallicRoughness.baseColorTexture.index < 0) return null;
                        int t = m.pbrMetallicRoughness.baseColorTexture.index;
                        if (g.textures != null && t < g.textures.Length && g.textures[t].source >= 0) image = g.textures[t].source;
                        break;
                    }
            // No name to match: the single material's own base-colour image (9 Dec 2026: Blender writes the normal map
            // as image 0, so "the first image" would have painted the crew with their normal maps).
            if (image < 0 && string.IsNullOrEmpty(material) && g.materials != null && g.materials.Length >= 1)
            {
                var only = g.materials[0].pbrMetallicRoughness?.baseColorTexture;
                if (only != null && only.index >= 0 && g.textures != null && only.index < g.textures.Length) image = g.textures[only.index].source;
            }
            if (image < 0 && (g.materials == null || g.materials.Length <= 1)) image = 0;
            if (image < 0) return null;
            var img = g.images[Mathf.Clamp(image, 0, g.images.Length - 1)];
            if (img.bufferView < 0) return null;
            var view = g.bufferViews[img.bufferView];
            string ext = img.mimeType == "image/jpeg" ? "jpg" : img.mimeType == "image/webp" ? null : "png";
            if (ext == null) { Debug.LogWarning($"[DallasDash] {glbPath}: WebP image, not baked"); return null; }

            Directory.CreateDirectory(Dir);
            string path = $"{Dir}/{name}.{ext}";
            if (!File.Exists(path) || File.GetLastWriteTimeUtc(glbPath) > File.GetLastWriteTimeUtc(path))
            {
                var data = new byte[view.byteLength];
                Buffer.BlockCopy(bytes, bin + view.byteOffset, data, 0, view.byteLength);
                File.WriteAllBytes(path, data);
                AssetDatabase.ImportAsset(path);
            }
            Configure(path, maxSize);
            return AssetDatabase.LoadAssetAtPath<Texture2D>(path);
        }

        /// The first material's normal map (tangent space, from meshy_cleanup.py) as a compressed normal-map asset, or
        /// null when the GLB has none.
        public static Texture2D NormalFromGlb(string glbPath, string name, int maxSize)
        {
            if (!File.Exists(glbPath)) return null;
            var (g, bytes, bin) = Load(glbPath);
            if (g.materials == null || g.materials.Length == 0 || g.textures == null || g.images == null) return null;
            var tref = g.materials[0].normalTexture;
            if (tref == null || tref.index < 0 || tref.index >= g.textures.Length) return null;
            int image = g.textures[tref.index].source;
            if (image < 0 || image >= g.images.Length || g.images[image].bufferView < 0 || g.images[image].mimeType != "image/png") return null;
            var view = g.bufferViews[g.images[image].bufferView];
            Directory.CreateDirectory(Dir);
            string path = $"{Dir}/{name}.png";
            if (!File.Exists(path) || File.GetLastWriteTimeUtc(glbPath) > File.GetLastWriteTimeUtc(path))
            {
                var data = new byte[view.byteLength];
                Buffer.BlockCopy(bytes, bin + view.byteOffset, data, 0, view.byteLength);
                File.WriteAllBytes(path, data);
                AssetDatabase.ImportAsset(path);
            }
            var imp = (TextureImporter)AssetImporter.GetAtPath(path);
            if (!imp) return null;
            bool dirty = imp.textureType != TextureImporterType.NormalMap || imp.maxTextureSize != maxSize || imp.isReadable;
            imp.textureType = TextureImporterType.NormalMap;
            imp.sRGBTexture = false;
            imp.mipmapEnabled = true;
            imp.isReadable = false;
            imp.maxTextureSize = maxSize;
            imp.textureCompression = TextureImporterCompression.Compressed;
            foreach (var platform in new[] { "Android", "iPhone" })
            {
                var s = imp.GetPlatformTextureSettings(platform);
                if (!s.overridden || s.format != TextureImporterFormat.ASTC_6x6 || s.maxTextureSize != maxSize) dirty = true;
                s.overridden = true; s.maxTextureSize = maxSize; s.format = TextureImporterFormat.ASTC_6x6;
                imp.SetPlatformTextureSettings(s);
            }
            if (dirty) imp.SaveAndReimport();
            return AssetDatabase.LoadAssetAtPath<Texture2D>(path);
        }

        static void Configure(string path, int maxSize)
        {
            var imp = (TextureImporter)AssetImporter.GetAtPath(path);
            if (!imp) return;
            bool dirty = imp.maxTextureSize != maxSize || imp.textureCompression != TextureImporterCompression.Compressed || imp.isReadable;
            imp.textureType = TextureImporterType.Default;
            imp.sRGBTexture = true;
            imp.mipmapEnabled = true;
            imp.isReadable = false;
            imp.maxTextureSize = maxSize;
            imp.textureCompression = TextureImporterCompression.Compressed;
            foreach (var platform in new[] { "Android", "iPhone" })
            {
                var s = imp.GetPlatformTextureSettings(platform);
                if (!s.overridden || s.format != TextureImporterFormat.ASTC_6x6 || s.maxTextureSize != maxSize) dirty = true;
                s.overridden = true;
                s.maxTextureSize = maxSize;
                s.format = TextureImporterFormat.ASTC_6x6;
                imp.SetPlatformTextureSettings(s);
            }
            if (dirty) imp.SaveAndReimport();
        }
    }
}
