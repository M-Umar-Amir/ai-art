//+------------------------------------------------------------------------+
//| TradeDesk.mq5                                                          |
//| Places the fills from epical.art/trade on an MT5 DEMO account.         |
//|                                                                        |
//| How it works: every PollSeconds it asks epical.art for new orders      |
//| (op=ea-sync), sizes each one from the risk % on THIS account, checks   |
//| the stop, target and margin again, sends a market order with its stop  |
//| and target, and reports the result (op=ea-report). Each order is       |
//| placed at most once (it is tagged "TD:<id>" and remembered).           |
//|                                                                        |
//| 1.1 (5 Dec 2026): only ONE copy works per terminal (others on other    |
//| charts stay idle and take over if it stops); duplicate positions for   |
//| the same desk trade are closed, keeping the first; a close from the    |
//| desk closes every copy of that trade.                                  |
//|                                                                        |
//| 1.11 (9 Dec 2026): shows the Trading Assistant's alerts (count         |
//| invalidated, confirmation taken, entry reached, stop moved, chart      |
//| reader setups) and pushes them to the MT5 phone app. Push needs your   |
//| MetaQuotes ID in Tools > Options > Notifications. Alerts never place   |
//| or change a trade.                                                     |
//|                                                                        |
//| Setup: Tools > Options > Expert Advisors > tick "Allow algorithmic     |
//| trading" and "Allow WebRequest for listed URL", add                    |
//| https://www.epical.art . Attach to ONE chart, paste the agent token.   |
//| Runs 24/7 on a MetaQuotes virtual server (Navigator > account >        |
//| Register a Virtual Server > Migrate); the allowed URL migrates too.    |
//+------------------------------------------------------------------------+
#property copyright "Epical Studio"
#property version   "1.11"
#property description "Places epical.art/trade fills on an MT5 demo account."
#include <Trade\Trade.mqh>

input string ApiUrl       = "https://www.epical.art/api/trade"; // Desk API (keep www)
input string AgentToken   = "";        // Agent token (from the desk owner)
input int    PollSeconds  = 30;        // How often to ask for new orders
input bool   DemoOnly     = true;      // Refuse to run on a real-money account
input double MaxRiskPct   = 2.0;       // Never risk more than this % per trade
input long   Magic        = 26120501;  // Tags this EA's trades
input string SymbolSuffix = "";        // e.g. ".m" if the broker adds one
input bool   ShowAlerts   = true;      // Show the Trading Assistant's alerts in MT5
input bool   PushAlerts   = true;      // Also push them to the MT5 phone app

CTrade trade;
int    g_polls = 0;
double g_me = 0;                 // this copy's token for the one-copy rule
bool   g_idleNoted = false;

//+------------------------------------------------------------------+
int OnInit()
  {
   if(StringLen(AgentToken) < 8)
     {
      Alert("TradeDesk: paste the agent token in the EA inputs.");
      return(INIT_PARAMETERS_INCORRECT);
     }
   if(DemoOnly && AccountInfoInteger(ACCOUNT_TRADE_MODE) != ACCOUNT_TRADE_MODE_DEMO)
     {
      Alert("TradeDesk: this is not a demo account, so the EA will not run (DemoOnly is on).");
      return(INIT_FAILED);
     }
   trade.SetExpertMagicNumber(Magic);
   trade.SetDeviationInPoints(50);
   MathSrand((int)(GetTickCount() ^ (uint)ChartID()));
   g_me = MathRand() * 32768.0 + MathRand() + 1.0;
   EventSetTimer(MathMax(10, PollSeconds));
   Print("TradeDesk 1.1: started on ", AccountInfoString(ACCOUNT_SERVER), " #", AccountInfoInteger(ACCOUNT_LOGIN));
   Poll();
   return(INIT_SUCCEEDED);
  }

void OnDeinit(const int reason)
  {
   EventKillTimer();
   if(GlobalVariableCheck("TD_OWNER") && GlobalVariableGet("TD_OWNER") == g_me)
      GlobalVariableDel("TD_OWNER");          // another chart's copy takes over at once
  }

//+------------------------------------------------------------------+
//| One copy per terminal. With TradeDesk on several charts, every   |
//| copy used to receive the same order at the same moment and place |
//| it (one approval became 22 trades). The first copy owns the job; |
//| the others stay idle and take over if the owner stops.           |
//+------------------------------------------------------------------+
bool IsOwner()
  {
   double now = (double)TimeLocal();
   bool stale = !GlobalVariableCheck("TD_OWNER") || !GlobalVariableCheck("TD_BEAT")
                || now - GlobalVariableGet("TD_BEAT") > 3 * MathMax(10, PollSeconds);
   if(stale)
      GlobalVariableSet("TD_OWNER", g_me);
   if(GlobalVariableGet("TD_OWNER") != g_me)
     {
      if(!g_idleNoted)
         Print("TradeDesk: another chart already runs TradeDesk, so this copy stays idle. Remove it from this chart.");
      g_idleNoted = true;
      return(false);
     }
   g_idleNoted = false;
   GlobalVariableSet("TD_BEAT", now);
   return(true);
  }

//+------------------------------------------------------------------+
//| More than one position for the same desk trade: keep the first   |
//| (earliest open), close the rest.                                 |
//+------------------------------------------------------------------+
void TrimDuplicates()
  {
   int n = PositionsTotal();
   ulong  tk[];
   string cm[];
   long   tm[];
   ArrayResize(tk, n);
   ArrayResize(cm, n);
   ArrayResize(tm, n);
   int m = 0;
   for(int i = 0; i < n; i++)
     {
      ulong t = PositionGetTicket(i);
      if(t == 0 || PositionGetInteger(POSITION_MAGIC) != Magic)
         continue;
      string c = PositionGetString(POSITION_COMMENT);
      if(StringFind(c, "TD:") != 0)
         continue;
      tk[m] = t;
      cm[m] = c;
      tm[m] = PositionGetInteger(POSITION_TIME_MSC);
      m++;
     }
   for(int a = 0; a < m; a++)
      for(int b = 0; b < m; b++)
         if(b != a && cm[b] == cm[a] && (tm[b] < tm[a] || (tm[b] == tm[a] && tk[b] < tk[a])))
           {
            if(trade.PositionClose(tk[a]))
               Print("TradeDesk: closed duplicate position #", tk[a], " (", cm[a], ")");
            else
               Print("TradeDesk: could not close duplicate #", tk[a], ": ", trade.ResultRetcodeDescription());
            break;
           }
  }
void OnTimer() { Poll(); }

//+------------------------------------------------------------------+
//| HTTP                                                             |
//+------------------------------------------------------------------+
bool Http(const string op, const string body, string &response)
  {
   string url = ApiUrl + "?op=" + op;
   string headers = "Content-Type: application/json\r\nAuthorization: Bearer " + AgentToken + "\r\n";
   char data[];
   char result[];
   string resultHeaders;
   int len = StringToCharArray(body, data, 0, WHOLE_ARRAY, CP_UTF8);
   if(len > 0)
      ArrayResize(data, len - 1);           // drop the terminating zero
   ResetLastError();
   int code = WebRequest("POST", url, headers, 15000, data, result, resultHeaders);
   if(code == -1)
     {
      int err = GetLastError();
      if(err == 4014)
         Print("TradeDesk: add https://www.epical.art in Tools > Options > Expert Advisors > Allow WebRequest.");
      else
         Print("TradeDesk: WebRequest failed, error ", err);
      return(false);
     }
   response = CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8);
   if(code != 200)
     {
      Print("TradeDesk: HTTP ", code, " ", StringSubstr(response, 0, 200));
      return(false);
     }
   return(true);
  }

string J(const string s)
  {
   string r = s;
   StringReplace(r, "\\", "\\\\");
   StringReplace(r, "\"", "\\\"");
   StringReplace(r, "\n", " ");
   StringReplace(r, "\r", " ");
   return("\"" + r + "\"");
  }
string N(const double v, const int digits) { return(DoubleToString(v, digits)); }

//+------------------------------------------------------------------+
//| Status report (every 4th poll)                                   |
//+------------------------------------------------------------------+
string StatusJson()
  {
   bool demo = (AccountInfoInteger(ACCOUNT_TRADE_MODE) == ACCOUNT_TRADE_MODE_DEMO);
   string acct = "{\"login\":" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN))
                 + ",\"server\":" + J(AccountInfoString(ACCOUNT_SERVER))
                 + ",\"company\":" + J(AccountInfoString(ACCOUNT_COMPANY))
                 + ",\"currency\":" + J(AccountInfoString(ACCOUNT_CURRENCY))
                 + ",\"balance\":" + N(AccountInfoDouble(ACCOUNT_BALANCE), 2)
                 + ",\"equity\":" + N(AccountInfoDouble(ACCOUNT_EQUITY), 2)
                 + ",\"free_margin\":" + N(AccountInfoDouble(ACCOUNT_MARGIN_FREE), 2)
                 + ",\"algo_allowed\":" + (TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) != 0 ? "true" : "false")
                 + ",\"demo\":" + (demo ? "true" : "false") + "}";
   string pos = "[";
   int n = 0;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong t = PositionGetTicket(i);
      if(t == 0 || PositionGetInteger(POSITION_MAGIC) != Magic)
         continue;
      if(n++ > 0)
         pos += ",";
      int d = (int)SymbolInfoInteger(PositionGetString(POSITION_SYMBOL), SYMBOL_DIGITS);
      pos += "{\"ticket\":" + IntegerToString((long)t)
             + ",\"symbol\":" + J(PositionGetString(POSITION_SYMBOL))
             + ",\"side\":" + J(PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY ? "BUY" : "SELL")
             + ",\"volume\":" + N(PositionGetDouble(POSITION_VOLUME), 2)
             + ",\"price\":" + N(PositionGetDouble(POSITION_PRICE_OPEN), d)
             + ",\"sl\":" + N(PositionGetDouble(POSITION_SL), d)
             + ",\"tp\":" + N(PositionGetDouble(POSITION_TP), d)
             + ",\"profit\":" + N(PositionGetDouble(POSITION_PROFIT), 2)
             + ",\"comment\":" + J(PositionGetString(POSITION_COMMENT)) + "}";
     }
   pos += "]";
   string deals = "[";
   n = 0;
   if(HistorySelect(TimeCurrent() - 7 * 86400, TimeCurrent() + 3600))
     {
      for(int i = HistoryDealsTotal() - 1; i >= 0 && n < 20; i--)
        {
         ulong t = HistoryDealGetTicket(i);
         if(t == 0 || HistoryDealGetInteger(t, DEAL_MAGIC) != Magic || HistoryDealGetInteger(t, DEAL_ENTRY) != DEAL_ENTRY_OUT)
            continue;
         if(n++ > 0)
            deals += ",";
         double pl = HistoryDealGetDouble(t, DEAL_PROFIT) + HistoryDealGetDouble(t, DEAL_SWAP) + HistoryDealGetDouble(t, DEAL_COMMISSION);
         deals += "{\"ticket\":" + IntegerToString((long)t)
                  + ",\"symbol\":" + J(HistoryDealGetString(t, DEAL_SYMBOL))
                  + ",\"profit\":" + N(pl, 2)
                  + ",\"time\":" + IntegerToString((long)HistoryDealGetInteger(t, DEAL_TIME))
                  + ",\"comment\":" + J(HistoryDealGetString(t, DEAL_COMMENT)) + "}";
        }
     }
   deals += "]";
   return("{\"version\":\"1.1\",\"account\":" + acct + ",\"positions\":" + pos + ",\"deals\":" + deals + "}");
  }

//+------------------------------------------------------------------+
//| Poll                                                             |
//+------------------------------------------------------------------+
void Poll()
  {
   if(!IsOwner())
      return;
   TrimDuplicates();
   string body = (g_polls % 4 == 0) ? StatusJson() : "{}";
   g_polls++;
   string resp;
   if(!Http("ea-sync", body, resp))
      return;
   string lines[];
   int n = StringSplit(resp, '\n', lines);
   bool kill = false;
   for(int i = 0; i < n; i++)
     {
      string f[];
      if(StringSplit(lines[i], '|', f) >= 2 && f[0] == "KILL")
         kill = (f[1] == "1");
     }
   for(int i = 0; i < n; i++)
     {
      string f[];
      int k = StringSplit(lines[i], '|', f);
      if(k >= 8 && f[0] == "ORDER")
        {
         if(kill)
            continue;                        // trading stopped on the desk
         HandleOrder(f[1], f[2], f[3], StringToDouble(f[4]), StringToDouble(f[5]), StringToDouble(f[6]),
                     (datetime)StringToInteger(f[7]));
        }
      else if(k >= 2 && f[0] == "CLOSE")
         HandleClose(f[1]);
      else if(k >= 3 && f[0] == "ALERT")
         HandleAlert(f[1], f[2]);
     }
  }

// A Trading Assistant alert: shown once (and pushed to the phone). It never trades.
void HandleAlert(const string id, const string text)
  {
   if(IsDone("A" + id))
      return;
   MarkDone("A" + id);
   string msg = "Trading Assistant: " + text;
   Print(msg);
   if(ShowAlerts)
      Alert(msg);
   if(PushAlerts && TerminalInfoInteger(TERMINAL_NOTIFICATIONS_ENABLED))
      SendNotification(StringSubstr(msg, 0, 255));
  }

//+------------------------------------------------------------------+
//| Once-only bookkeeping                                            |
//+------------------------------------------------------------------+
string Key(const string id) { return("TD_" + id); }
bool   IsDone(const string id) { return(GlobalVariableCheck(Key(id))); }
void   MarkDone(const string id) { GlobalVariableSet(Key(id), (double)TimeCurrent()); }

// Ticket of a position or deal already tagged with this id (0 if none).
ulong AlreadyPlaced(const string id)
  {
   string tag = "TD:" + id;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong t = PositionGetTicket(i);
      if(t != 0 && PositionGetInteger(POSITION_MAGIC) == Magic && StringFind(PositionGetString(POSITION_COMMENT), tag) == 0)
         return(t);
     }
   if(HistorySelect(TimeCurrent() - 3 * 86400, TimeCurrent() + 3600))
      for(int i = HistoryDealsTotal() - 1; i >= 0; i--)
        {
         ulong t = HistoryDealGetTicket(i);
         if(t != 0 && HistoryDealGetInteger(t, DEAL_MAGIC) == Magic && StringFind(HistoryDealGetString(t, DEAL_COMMENT), tag) == 0)
            return(t);
        }
   return(0);
  }

//+------------------------------------------------------------------+
//| Symbol names: Tradepedia uses XM names (GOLD, US100Cash, SOLUSD) |
//+------------------------------------------------------------------+
bool Exists(const string s)
  {
   bool custom = false;
   return(StringLen(s) > 0 && SymbolExist(s, custom));
  }

string FindSymbol(const string name)
  {
   if(Exists(name + SymbolSuffix)) return(name + SymbolSuffix);
   if(Exists(name)) return(name);
   string alias[][2] = {{"GOLD", "XAUUSD"}, {"SILVER", "XAGUSD"}, {"OILCash", "USOIL"}, {"OILCash", "WTI"},
                         {"BRENTCash", "UKOIL"}, {"BRENTCash", "BRENT"}, {"US30Cash", "US30"}, {"US100Cash", "NAS100"},
                         {"US500Cash", "US500"}, {"GER40Cash", "GER40"}};
   for(int i = 0; i < ArrayRange(alias, 0); i++)
     {
      if(StringCompare(alias[i][0], name, false) == 0)
        {
         if(Exists(alias[i][1] + SymbolSuffix)) return(alias[i][1] + SymbolSuffix);
         if(Exists(alias[i][1])) return(alias[i][1]);
        }
      if(StringCompare(alias[i][1], name, false) == 0 && Exists(alias[i][0]))
         return(alias[i][0]);
     }
   // last resort: a broker symbol that starts with the name (e.g. "GOLD." or "SOLUSDm")
   string up = name;
   StringToUpper(up);
   for(int i = 0; i < SymbolsTotal(false); i++)
     {
      string s = SymbolName(i, false), su = s;
      StringToUpper(su);
      if(StringFind(su, up) == 0 && StringLen(su) <= StringLen(up) + 3)
         return(s);
     }
   return("");
  }

int VolumeDigits(const double step)
  {
   int d = 0;
   double s = step;
   while(d < 8 && MathAbs(s - MathRound(s)) > 1e-9) { s *= 10; d++; }
   return(d);
  }

//+------------------------------------------------------------------+
//| Place one order                                                  |
//+------------------------------------------------------------------+
void Fail(const string id, const string sym, const string why)
  {
   MarkDone(id);
   Report(id, "order", false, 0, 0, 0, sym, why);
  }

void HandleOrder(const string id, const string name, const string side, double sl, double tp, const double riskPct, const datetime expires)
  {
   if(IsDone(id))
      return;
   ulong had = AlreadyPlaced(id);
   if(had != 0) { MarkDone(id); Report(id, "order", true, had, 0, 0, name, "already placed earlier"); return; }
   if(TimeGMT() > expires) { Fail(id, name, "order expired before the EA saw it"); return; }
   if(TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) == 0 || MQLInfoInteger(MQL_TRADE_ALLOWED) == 0)
     {
      Print("TradeDesk: the Algo Trading button is off; order ", id, " waits.");
      return;                                 // not marked done: placed once trading is allowed
     }
   string sym = FindSymbol(name);
   if(sym == "") { Fail(id, name, name + " is not available at this broker"); return; }
   SymbolSelect(sym, true);
   MqlTick tk;
   if(!SymbolInfoTick(sym, tk) || tk.bid <= 0) { Fail(id, sym, "no live price"); return; }
   bool buy = (side == "BUY");
   double price = buy ? tk.ask : tk.bid;
   int digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
   double point = SymbolInfoDouble(sym, SYMBOL_POINT);
   if(sl <= 0) { Fail(id, sym, "no stop-loss"); return; }
   if(buy ? (sl >= tk.bid) : (sl <= tk.ask)) { Fail(id, sym, "price is already through the stop-loss"); return; }
   if(tp > 0 && (buy ? (tp <= tk.ask) : (tp >= tk.bid))) { Fail(id, sym, "price is already past the take-profit"); return; }
   long stopsLevel = SymbolInfoInteger(sym, SYMBOL_TRADE_STOPS_LEVEL);
   if(MathAbs(price - sl) < stopsLevel * point) { Fail(id, sym, "stop-loss is closer than the broker allows"); return; }
   sl = NormalizeDouble(sl, digits);
   tp = (tp > 0) ? NormalizeDouble(tp, digits) : 0;

   // Lot size from the risk % of THIS account's equity.
   double risk = MathMin(riskPct, MaxRiskPct);
   double equity = AccountInfoDouble(ACCOUNT_EQUITY);
   double lossPerLot = 0;
   ENUM_ORDER_TYPE type = buy ? ORDER_TYPE_BUY : ORDER_TYPE_SELL;
   if(!OrderCalcProfit(type, sym, 1.0, price, sl, lossPerLot)) { Fail(id, sym, "cannot value the stop-loss"); return; }
   lossPerLot = MathAbs(lossPerLot);
   if(lossPerLot <= 0) { Fail(id, sym, "stop-loss value is zero"); return; }
   double step = SymbolInfoDouble(sym, SYMBOL_VOLUME_STEP);
   double vmin = SymbolInfoDouble(sym, SYMBOL_VOLUME_MIN);
   double vmax = SymbolInfoDouble(sym, SYMBOL_VOLUME_MAX);
   double vol = MathFloor((equity * risk / 100.0) / lossPerLot / step) * step;
   if(vol < vmin)
     {
      double minRisk = vmin * lossPerLot / equity * 100.0;
      if(minRisk > MaxRiskPct) { Fail(id, sym, StringFormat("even %.2f lot risks %.2f%% (limit %.1f%%)", vmin, minRisk, MaxRiskPct)); return; }
      vol = vmin;
     }
   vol = NormalizeDouble(MathMin(vol, vmax), VolumeDigits(step));
   double margin = 0;
   if(!OrderCalcMargin(type, sym, vol, price, margin)) { Fail(id, sym, "cannot calculate margin"); return; }
   if(margin * 1.2 > AccountInfoDouble(ACCOUNT_MARGIN_FREE)) { Fail(id, sym, StringFormat("not enough free margin (needs %.2f)", margin * 1.2)); return; }

   trade.SetTypeFillingBySymbol(sym);
   string comment = "TD:" + id;
   bool sent = buy ? trade.Buy(vol, sym, 0, sl, tp, comment) : trade.Sell(vol, sym, 0, sl, tp, comment);
   uint rc = trade.ResultRetcode();
   if(sent && (rc == TRADE_RETCODE_DONE || rc == TRADE_RETCODE_PLACED || rc == TRADE_RETCODE_DONE_PARTIAL))
     {
      MarkDone(id);
      Report(id, "order", true, trade.ResultDeal() > 0 ? trade.ResultDeal() : trade.ResultOrder(), trade.ResultPrice(), vol, sym,
             StringFormat("%s %.2f lot, risk %.2f%%", side, vol, vol * lossPerLot / equity * 100.0));
     }
   else
      Fail(id, sym, StringFormat("broker refused: %u %s", rc, trade.ResultRetcodeDescription()));
  }

//+------------------------------------------------------------------+
//| Close a position the desk closed by hand                         |
//+------------------------------------------------------------------+
void HandleClose(const string id)
  {
   string key = "TDC_" + id;
   if(GlobalVariableCheck(key))
      return;
   string tag = "TD:" + id;
   ulong mine[];
   string sym = "";
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong t = PositionGetTicket(i);
      if(t == 0 || PositionGetInteger(POSITION_MAGIC) != Magic || StringFind(PositionGetString(POSITION_COMMENT), tag) != 0)
         continue;
      sym = PositionGetString(POSITION_SYMBOL);
      int k = ArraySize(mine);
      ArrayResize(mine, k + 1);
      mine[k] = t;
     }
   GlobalVariableSet(key, (double)TimeCurrent());
   int n = ArraySize(mine);
   if(n == 0)
     {
      Report(id, "close", true, 0, 0, 0, "", "no open MT5 position for this trade");
      return;
     }
   bool ok = true;
   double px = 0;
   string why = "";
   for(int k = 0; k < n; k++)                // every copy of this trade, not just one
     {
      if(trade.PositionClose(mine[k]))
         px = trade.ResultPrice();
      else
        {
         ok = false;
         why = trade.ResultRetcodeDescription();
        }
     }
   Report(id, "close", ok, mine[0], px, 0, sym, ok ? (n > 1 ? StringFormat("closed (%d copies)", n) : "closed") : why);
  }

//+------------------------------------------------------------------+
void Report(const string id, const string kind, const bool ok, const ulong ticket, const double price, const double vol,
            const string sym, const string msg)
  {
   string body = "{\"id\":" + J(id) + ",\"kind\":" + J(kind) + ",\"ok\":" + (ok ? "true" : "false")
                 + ",\"ticket\":" + IntegerToString((long)ticket) + ",\"price\":" + N(price, 8)
                 + ",\"volume\":" + N(vol, 2) + ",\"symbol\":" + J(sym) + ",\"message\":" + J(msg) + "}";
   string resp;
   Http("ea-report", body, resp);
   Print("TradeDesk: ", kind, " ", id, " ", (ok ? "OK " : "FAILED "), msg);
  }
//+------------------------------------------------------------------+
