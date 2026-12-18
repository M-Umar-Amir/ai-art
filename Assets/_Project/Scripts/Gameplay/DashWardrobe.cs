using DallasDash.Core;
using UnityEngine;

namespace DallasDash.Gameplay
{
    public class DashWardrobe : MonoBehaviour
    {
        public int character;
        Renderer[] renderers;
        MaterialPropertyBlock properties;
        int last = -1;
        /// Cool silhouette rim on the riders (AAA-feel pass, 18 Dec 2026); ToonCurved _RiderRim.
        public const float RimStrength = 0.55f;
        void Start() { renderers = GetComponentsInChildren<Renderer>(); properties = new MaterialPropertyBlock(); Apply(); }
        void Update() { if (DashInventory.Outfit(character) != last) Apply(); }
        void Apply()
        {
            last = DashInventory.Outfit(character);
            if (renderers == null) return;
            foreach (var renderer in renderers)
            {
                if (!renderer) continue;
                var filter = renderer.GetComponent<MeshFilter>();
                var mesh = filter ? filter.sharedMesh : renderer is SkinnedMeshRenderer skin ? skin.sharedMesh : null;
                if (!mesh) continue;
                var b = mesh.bounds;
                renderer.GetPropertyBlock(properties);
                properties.SetFloat("_Outfit", last); properties.SetFloat("_CrewIndex", character);
                properties.SetFloat("_WardrobeMin", b.min.y); properties.SetFloat("_WardrobeHeight", b.size.y);
                properties.SetFloat("_RiderRim", RimStrength);
                properties.SetColor("_RiderRimColor", new Color(0.45f, 0.85f, 1f));
                renderer.SetPropertyBlock(properties);
            }
        }
    }
}
