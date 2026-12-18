using DallasDash.Core;
using UnityEngine;

namespace DallasDash.Gameplay
{
    /// Soft contact shadow under a rider or the officer (AAA-feel pass, 18 Dec 2026). A child quad that stays on the
    /// ground under the target, shrinks and fades as it jumps, and hides on walls. FoodInc/BlobShadowCurved.
    public class BlobShadow : MonoBehaviour
    {
        public Material material;
        /// Footprint in metres (x across, y along the ride).
        public Vector2 size = new(1.3f, 2.6f);
        public float opacity = 0.8f;
        RiderController rider;
        Transform quad;
        Renderer quadRenderer;
        MaterialPropertyBlock block;
        static Mesh mesh;
        static readonly int ColorId = Shader.PropertyToID("_BaseColor");

        void Start()
        {
            if (!material) { enabled = false; return; }
            rider = GetComponent<RiderController>();
            if (!mesh)
            {
                mesh = new Mesh { name = "Blob shadow quad" };
                mesh.vertices = new[] { new Vector3(-.5f, 0, -.5f), new Vector3(.5f, 0, -.5f), new Vector3(-.5f, 0, .5f), new Vector3(.5f, 0, .5f) };
                mesh.uv = new[] { new Vector2(0, 0), new Vector2(1, 0), new Vector2(0, 1), new Vector2(1, 1) };
                mesh.triangles = new[] { 0, 2, 1, 1, 2, 3 };
                mesh.normals = new[] { Vector3.up, Vector3.up, Vector3.up, Vector3.up };
                mesh.RecalculateBounds();
            }
            var go = new GameObject("Contact shadow");
            quad = go.transform;
            go.AddComponent<MeshFilter>().sharedMesh = mesh;
            quadRenderer = go.AddComponent<MeshRenderer>();
            quadRenderer.sharedMaterial = material;
            quadRenderer.shadowCastingMode = UnityEngine.Rendering.ShadowCastingMode.Off;
            quadRenderer.receiveShadows = false;
            block = new MaterialPropertyBlock();
        }

        void LateUpdate()
        {
            if (!quad) return;
            Vector3 p = transform.position;
            float height = 0f;
            bool show = gameObject.activeInHierarchy;
            if (rider)
            {
                height = rider.JumpHeight;
                var surface = rider.Traversal.Surface;
                show &= surface == RunSurface.Road || surface == RunSurface.Rooftop;
            }
            quad.gameObject.SetActive(show);
            if (!show) return;
            float lift = Mathf.Clamp01(height / 3f);
            quad.SetPositionAndRotation(new Vector3(p.x, p.y - height + 0.02f, p.z), Quaternion.Euler(0f, transform.eulerAngles.y, 0f));
            quad.localScale = new Vector3(size.x, 1f, size.y) * Mathf.Lerp(1f, 0.6f, lift);
            block.SetColor(ColorId, new Color(0.02f, 0.02f, 0.05f, opacity * Mathf.Lerp(1f, 0.25f, lift)));
            quadRenderer.SetPropertyBlock(block);
        }

        // The quad is not parented (it stays on the ground in world space), so follow the target's active state.
        void OnDisable() { if (quad) quad.gameObject.SetActive(false); }
        void OnDestroy() { if (quad) Destroy(quad.gameObject); }
    }
}
