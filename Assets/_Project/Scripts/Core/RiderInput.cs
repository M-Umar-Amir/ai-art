using UnityEngine;
using UnityEngine.InputSystem;

namespace DallasDash.Core
{
    /// Swipe (touch) and arrow/WASD (keyboard) mapped to the four runner actions. Polled once per frame.
    ///
    /// Touch rules (18 Dec 2026, after the Redmi 13 test said the swipe felt unintuitive):
    /// - the finger can stay down: after each swipe the start point moves to where the finger is,
    ///   so left-left or left-then-up works in one drag;
    /// - a swipe fires as soon as the finger has travelled about 4 mm (it used to need ~6 mm);
    /// - sideways wins over slanted: a swipe counts as up/down only when it is clearly vertical;
    /// - swipes are queued (up to 2, each lives 0.35 s), so a swipe made while the rider is busy
    ///   (a climb or a lane move) runs right after instead of being lost.
    public static class RiderInput
    {
        /// Down slides on a surface and dives during a jump.
        public enum Action { None, Left, Right, Jump, Down }

        /// About 4 mm of finger travel whatever the screen density.
        static float SwipeMinPixels => Screen.dpi > 0f ? Mathf.Clamp(Screen.dpi * 0.16f, 22f, 90f) : 40f;
        /// Vertical swipes need a little more travel, so a sloppy sideways swipe never turns into a jump.
        const float VerticalExtra = 1.1f;
        /// Up/down only when |dy| is this many times |dx| (about 49 degrees from horizontal), so slanted swipes stay sideways.
        const float VerticalBias = 1.15f;
        /// A quick flick released before the full distance still counts at this fraction of it.
        const float FlickFraction = 0.55f;
        const float FlickSeconds = 0.18f;
        const float QueueLife = 0.35f;

        static Vector2 anchor;
        static float anchorTime;
        static bool tracking;
        static int lastFrame = -1;
        static readonly Action[] queue = new Action[2];
        static readonly float[] queuedAt = new float[2];
        static int count;
        /// Replaces device input when set (screenshot autopilot, tests). Bypasses the queue.
        public static System.Func<Action> Override;

        /// The oldest waiting action, or None. Stays until Consume() (or it expires).
        public static Action Poll()
        {
            if (Override != null) return Override();
            if (Time.frameCount != lastFrame)
            {
                lastFrame = Time.frameCount;
                Expire();
                var a = Read();
                if (a != Action.None) Enqueue(a);
            }
            return count > 0 ? queue[0] : Action.None;
        }

        /// The caller acted on the current action: drop it so the next queued one comes up.
        public static void Consume()
        {
            if (count == 0) return;
            queue[0] = queue[1]; queuedAt[0] = queuedAt[1];
            count--;
        }

        /// Drop everything waiting (run start, pause, revive).
        public static void ClearBuffer() { count = 0; tracking = false; }

        static void Enqueue(Action a)
        {
            if (count == queue.Length) Consume();
            queue[count] = a; queuedAt[count] = Time.unscaledTime;
            count++;
        }

        static void Expire()
        {
            while (count > 0 && Time.unscaledTime - queuedAt[0] > QueueLife) Consume();
        }

        static Action Read()
        {
            var kb = Keyboard.current;
            if (kb != null)
            {
                if (kb.leftArrowKey.wasPressedThisFrame || kb.aKey.wasPressedThisFrame) return Action.Left;
                if (kb.rightArrowKey.wasPressedThisFrame || kb.dKey.wasPressedThisFrame) return Action.Right;
                if (kb.upArrowKey.wasPressedThisFrame || kb.wKey.wasPressedThisFrame || kb.spaceKey.wasPressedThisFrame) return Action.Jump;
                if (kb.downArrowKey.wasPressedThisFrame || kb.sKey.wasPressedThisFrame) return Action.Down;
            }

            var ts = Touchscreen.current;
            if (ts == null) return Action.None;
            var t = ts.primaryTouch;
            if (t.press.wasPressedThisFrame)
            {
                anchor = t.position.ReadValue();
                anchorTime = Time.unscaledTime;
                tracking = true;
                return Action.None;
            }
            if (!tracking) return Action.None;
            Vector2 pos = t.position.ReadValue();
            if (t.press.isPressed)
            {
                var a = Classify(pos - anchor, 1f);
                if (a != Action.None) { anchor = pos; anchorTime = Time.unscaledTime; }
                return a;
            }
            // Released: a short fast flick that did not reach the full distance still counts.
            tracking = false;
            if (Time.unscaledTime - anchorTime <= FlickSeconds) return Classify(pos - anchor, FlickFraction);
            return Action.None;
        }

        static Action Classify(Vector2 d, float scale)
        {
            float min = SwipeMinPixels * scale;
            float ax = Mathf.Abs(d.x), ay = Mathf.Abs(d.y);
            bool vertical = ay > ax * VerticalBias;
            if (vertical)
            {
                if (ay < min * VerticalExtra) return Action.None;
                return d.y > 0 ? Action.Jump : Action.Down;
            }
            if (ax < min) return Action.None;
            return d.x < 0 ? Action.Left : Action.Right;
        }
    }
}
