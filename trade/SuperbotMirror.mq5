//+------------------------------------------------------------------------+
//| SuperbotMirror.mq5                                                     |
//| Copies the Superbot from epical.art/trade onto an MT5 account          |
//| (made for the IC Markets demo, 19 Dec 2026).                           |
//|                                                                        |
//| The Superbot keeps deciding on epical.art. Every PollSeconds this EA   |
//| asks it what it holds (op=sb-mirror) and copies it:                    |
//|  - a NEW Superbot trade (opened in the last MaxAgeMin minutes) is      |
//|    opened here, sized from the same risk % of THIS account's balance;  |
//|  - a waiting pullback order becomes a limit order here;                |
//|  - when the Superbot moves its stop, the stop here moves by the same   |
//|    amount; part closes are copied; when the Superbot closes a trade    |
//|    (or cancels an order), it is closed or cancelled here.              |
//| Trades that were already open when the EA first started are skipped.   |
//| XM's prices differ a little from this broker's: every price is shifted |
//| by the gap measured when the trade or order started.                   |
//|                                                                        |
//| Setup: Tools > Options > Expert Advisors > tick "Allow algorithmic     |
//| trading" and "Allow WebRequest for listed URL", add                    |
//| https://www.epical.art . Attach to ONE chart (any symbol), paste the   |
//| agent token, press AutoTrading. The chart shows what it is doing.      |
//+------------------------------------------------------------------------+
#property copyright "Epical Studio"
#property version   "1.02"
#property description "Copies the epical.art Superbot onto this MT5 account."
#include <Trade\Trade.mqh>

input string ApiUrl         = "https://www.epical.art/api/trade"; // Desk API (keep www)
input string AgentToken     = "";        // Agent token (same one the TradeDesk EA uses)
input int    PollSeconds    = 60;        // How often to ask the Superbot
input bool   DemoOnly       = true;      // Refuse to run on a real-money account
input double RiskScale      = 1.0;       // 1 = same risk % as the Superbot; 0.5 = half
input double MaxRiskPct     = 2.0;       // Never risk more than this % on one trade
input double MaxOpenRiskPct = 8.0;       // Never more than this % at risk in all trades together
input int    MaxAgeMin      = 30;        // Copy a new Superbot trade only this many minutes after it opened
input double MinStopLeft    = 0.5;       // ...and only while at least this share of its stop distance is left
input long   Magic          = 26121901;  // Tags this EA's trades
input string SymbolMap      = "";        // Overrides, e.g. "OIL=XTIUSD;NASDAQ=USTEC"

CTrade trade;

// one record per Superbot id the EA has seen
struct Rec
  {
   string id;        // Superbot id (sb-..., pullback orders sb-pb-...)
   int    st;        // 0 skip, 1 pending order here, 2 position here, 3 done
   ulong  tk;        // order ticket (= the position's identifier once filled)
   double off;       // broker price minus XM price, when it started
   double vol0;      // lots when opened here
   int    miss;      // polls in a row the Superbot did not list it
   string sym;       // broker symbol
   long   at;        // last change (unix)
  };
Rec    R[];
bool   g_loaded = false, g_fresh = false;
string g_status = "starting", g_unmapped = "";
double g_sbBal = 0;
datetime g_lastOk = 0;
int    g_brokerOff = 0;

//---------------------------------------------------------------- markets
string MarketCands(const string mk)
  {
   if(mk=="SPX")    return "US500,SP500,SPX500";
   if(mk=="DJI")    return "US30,DJ30,WS30";
   if(mk=="NASDAQ") return "USTEC,NAS100,US100";
   if(mk=="GOLD")   return "XAUUSD,GOLD";
   if(mk=="SILVER") return "XAGUSD,SILVER";
   if(mk=="BTC")    return "BTCUSD";
   if(mk=="ETH")    return "ETHUSD";
   if(mk=="SOL")    return "SOLUSD";
   if(mk=="DXY")    return "USDX,DXY";
   if(mk=="OIL")    return "XTIUSD,WTI,USOIL";
   if(mk=="BRENT")  return "XBRUSD,UKOIL,BRENT";
   if(mk=="COPPER") return "XCUUSD,COPPER";
   if(mk=="PLAT")   return "XPTUSD";
   if(mk=="DAX")    return "DE40,GER40,DE30";
   if(mk=="NI225")  return "JP225";
   if(mk=="RUT")    return "US2000";
   if(mk=="UKX")    return "UK100";
   if(mk=="SX5E")   return "STOXX50,EU50";
   if(mk=="CAC")    return "F40,FRA40";
   if(mk=="SMI")    return "CH20,SWI20";
   if(mk=="ASX")    return "AUS200";
   if(mk=="HSI")    return "HK50";
   if(mk=="NVDA" || mk=="AAPL" || mk=="MSFT" || mk=="AMZN" || mk=="TSLA" || mk=="GOOGL" || mk=="META" || mk=="AVGO" || mk=="AMD" || mk=="NFLX")
      return mk + ".NAS," + mk;
   return mk;                                   // currency pairs keep their names
  }

string g_mapK[], g_mapV[];
string Resolve(const string mk)
  {
   for(int i=0;i<ArraySize(g_mapK);i++) if(g_mapK[i]==mk) return g_mapV[i];
   string found = "";
   // 1) the user's overrides
   string pairs[]; int np = StringSplit(SymbolMap, ';', pairs);
   for(int i=0;i<np && found=="";i++)
     {
      string kv[]; if(StringSplit(pairs[i], '=', kv)==2) { string k=kv[0], v=kv[1]; StringTrimLeft(k); StringTrimRight(k); StringTrimLeft(v); StringTrimRight(v); if(k==mk) found=v; }
     }
   // 2) known names, exact, then with a broker suffix (XAUUSD.a)
   if(found=="")
     {
      string c[]; int nc = StringSplit(MarketCands(mk), ',', c);
      for(int i=0;i<nc && found=="";i++) { bool custom=false; if(SymbolExist(c[i], custom) && !custom) found=c[i]; }
      for(int i=0;i<nc && found=="";i++)
         for(int j=0;j<SymbolsTotal(false) && found=="";j++) { string s=SymbolName(j,false); if(StringFind(s, c[i])==0 && StringLen(s)<=StringLen(c[i])+4) found=s; }
     }
   if(found!="") SymbolSelect(found, true);
   int n = ArraySize(g_mapK); ArrayResize(g_mapK, n+1); ArrayResize(g_mapV, n+1); g_mapK[n]=mk; g_mapV[n]=found;
   if(found=="") { Print("SuperbotMirror: no symbol here for the Superbot market ", mk, " (add it in SymbolMap). Its trades are skipped."); if(StringFind(g_unmapped, mk)<0) g_unmapped += (g_unmapped==""?"":", ") + mk; }
   else Print("SuperbotMirror: ", mk, " -> ", found);
   return found;
  }

//---------------------------------------------------------------- records (kept in MQL5\Files, so a restart remembers them)
string StateFile() { return "SuperbotMirror-" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + ".txt"; }
int Find(const string id) { for(int i=0;i<ArraySize(R);i++) if(R[i].id==id) return i; return -1; }
int Add(const string id, int st, const string sym)
  {
   int n = ArraySize(R); ArrayResize(R, n+1);
   R[n].id=id; R[n].st=st; R[n].tk=0; R[n].off=0; R[n].vol0=0; R[n].miss=0; R[n].sym=sym; R[n].at=(long)TimeGMT();
   return n;
  }
void Load()
  {
   ArrayResize(R, 0);
   int h = FileOpen(StateFile(), FILE_READ|FILE_TXT|FILE_ANSI);
   if(h==INVALID_HANDLE) { g_fresh = true; g_loaded = true; return; }
   while(!FileIsEnding(h))
     {
      string f[]; if(StringSplit(FileReadString(h), '|', f) < 8) continue;
      int i = Add(f[0], (int)StringToInteger(f[1]), f[6]);
      R[i].tk=(ulong)StringToInteger(f[2]); R[i].off=StringToDouble(f[3]); R[i].vol0=StringToDouble(f[4]); R[i].miss=(int)StringToInteger(f[5]); R[i].at=StringToInteger(f[7]);
     }
   FileClose(h); g_loaded = true;
  }
void Save()
  {
   int h = FileOpen(StateFile(), FILE_WRITE|FILE_TXT|FILE_ANSI);
   if(h==INVALID_HANDLE) { Print("SuperbotMirror: cannot save ", StateFile()); return; }
   long cut = (long)TimeGMT() - 14*86400;
   for(int i=0;i<ArraySize(R);i++)
     {
      if(R[i].st!=1 && R[i].st!=2 && R[i].at<cut) continue;     // forget finished ones after 2 weeks
      FileWriteString(h, R[i].id+"|"+IntegerToString(R[i].st)+"|"+IntegerToString((long)R[i].tk)+"|"+DoubleToString(R[i].off,8)+"|"+
                      DoubleToString(R[i].vol0,2)+"|"+IntegerToString(R[i].miss)+"|"+R[i].sym+"|"+IntegerToString(R[i].at)+"\r\n");
     }
   FileClose(h);
  }

// a short tag for the order comment (the full id is too long for MT5)
string Tag(const string id)
  {
   uint h = 2166136261;
   for(int i=0;i<StringLen(id);i++) { h ^= (uint)StringGetCharacter(id,i); h *= 16777619; }
   return "SB:" + StringFormat("%08X", h);
  }

//---------------------------------------------------------------- broker helpers
bool PosById(ulong ident, ulong &ticket)
  {
   for(int i=PositionsTotal()-1;i>=0;i--)
     {
      ulong t = PositionGetTicket(i);
      if(t>0 && (ulong)PositionGetInteger(POSITION_IDENTIFIER)==ident) { ticket=t; return true; }
     }
   return false;
  }
bool PosByTag(const string tag, ulong &ticket)
  {
   for(int i=PositionsTotal()-1;i>=0;i--)
     {
      ulong t = PositionGetTicket(i);
      if(t>0 && PositionGetInteger(POSITION_MAGIC)==Magic && PositionGetString(POSITION_COMMENT)==tag) { ticket=t; return true; }
     }
   return false;
  }
double Norm(const string sym, double price) { double ts=SymbolInfoDouble(sym, SYMBOL_TRADE_TICK_SIZE); if(ts<=0) ts=SymbolInfoDouble(sym, SYMBOL_POINT); return NormalizeDouble(MathRound(price/ts)*ts, (int)SymbolInfoInteger(sym, SYMBOL_DIGITS)); }
double LotsDown(const string sym, double lots) { double st=SymbolInfoDouble(sym, SYMBOL_VOLUME_STEP); if(st<=0) st=0.01; return NormalizeDouble(MathFloor(lots/st+1e-9)*st, 2); }

// money lost on 1 lot from price to stop
double LossPerLot(const string sym, bool buy, double price, double sl)
  {
   double p = 0;
   if(!OrderCalcProfit(buy?ORDER_TYPE_BUY:ORDER_TYPE_SELL, sym, 1.0, price, sl, p)) return 0;
   return MathAbs(p);
  }
// money at risk now in this EA's open positions and orders (to their stops)
double OpenRisk()
  {
   double sum = 0;
   for(int i=PositionsTotal()-1;i>=0;i--)
     {
      ulong t = PositionGetTicket(i); if(t==0 || PositionGetInteger(POSITION_MAGIC)!=Magic) continue;
      string s = PositionGetString(POSITION_SYMBOL); bool buy = PositionGetInteger(POSITION_TYPE)==POSITION_TYPE_BUY;
      double sl = PositionGetDouble(POSITION_SL), op = PositionGetDouble(POSITION_PRICE_OPEN);
      if(sl>0 && (buy ? sl<op : sl>op)) sum += LossPerLot(s, buy, op, sl) * PositionGetDouble(POSITION_VOLUME);
     }
   for(int i=OrdersTotal()-1;i>=0;i--)
     {
      ulong t = OrderGetTicket(i); if(t==0 || OrderGetInteger(ORDER_MAGIC)!=Magic) continue;
      string s = OrderGetString(ORDER_SYMBOL); bool buy = OrderGetInteger(ORDER_TYPE)==ORDER_TYPE_BUY_LIMIT;
      sum += LossPerLot(s, buy, OrderGetDouble(ORDER_PRICE_OPEN), OrderGetDouble(ORDER_SL)) * OrderGetDouble(ORDER_VOLUME_CURRENT);
     }
   return sum;
  }
// lots for riskPct % of the balance between price and sl; 0 = skip (why says so)
double Size(const string sym, bool buy, double price, double sl, double riskPct, string &why)
  {
   double pct = MathMin(riskPct * RiskScale, MaxRiskPct);
   double bal = AccountInfoDouble(ACCOUNT_BALANCE), money = bal * pct / 100.0;
   double lpl = LossPerLot(sym, buy, price, sl);
   if(lpl<=0) { why="cannot price the stop"; return 0; }
   if(OpenRisk() + money > bal * MaxOpenRiskPct / 100.0) { why=StringFormat("more than %.1f%% would be at risk in all trades", MaxOpenRiskPct); return 0; }
   double lots = LotsDown(sym, MathMin(money / lpl, SymbolInfoDouble(sym, SYMBOL_VOLUME_MAX)));
   if(lots < SymbolInfoDouble(sym, SYMBOL_VOLUME_MIN)) { why=StringFormat("the smallest lot risks more than %.2f%%", pct); return 0; }
   double margin = 0;
   if(OrderCalcMargin(buy?ORDER_TYPE_BUY:ORDER_TYPE_SELL, sym, lots, price, margin) && margin > AccountInfoDouble(ACCOUNT_MARGIN_FREE) * 0.9) { why="not enough free margin"; return 0; }
   return lots;
  }

// broker price minus XM price: the broker's 1-hour (pullback) or 1-minute (trade) close at a UTC time vs XM's price then
double Gap(const string sym, ENUM_TIMEFRAMES tf, long utc, double xmPrice)
  {
   datetime t = (datetime)(utc + g_brokerOff);
   int sh = iBarShift(sym, tf, t, false);
   double c = sh>=0 ? iClose(sym, tf, sh) : 0;
   if(c<=0 || xmPrice<=0) return 0;
   double g = c - xmPrice;
   return MathAbs(g) > xmPrice * 0.03 ? 0 : g;            // a wild gap = wrong bar: trust XM's price
  }

//---------------------------------------------------------------- the Superbot's list
struct Item { string kind, id, mk, side; double a, b, c, d, e; long t1, t2; string part; };
Item L[];
bool Fetch()
  {
   char data[], res[]; string rh;
   StringToCharArray("{}", data, 0, 2);
   string headers = "Content-Type: application/json\r\nAuthorization: Bearer " + AgentToken + "\r\n";
   ResetLastError();
   int code = WebRequest("POST", ApiUrl + "?op=sb-mirror", headers, 15000, data, res, rh);
   if(code==-1) { int e=GetLastError(); g_status = e==4014 ? "add https://www.epical.art in Tools > Options > Expert Advisors > Allow WebRequest" : "no connection (" + IntegerToString(e) + ")"; return false; }
   if(code!=200) { g_status = code==401 ? "the agent token was refused" : "server answered " + IntegerToString(code); return false; }
   string lines[]; int n = StringSplit(CharArrayToString(res, 0, WHOLE_ARRAY, CP_UTF8), '\n', lines);
   ArrayResize(L, 0); bool ok = false;
   for(int i=0;i<n;i++)
     {
      string f[]; int k = StringSplit(lines[i], '|', f);
      if(k>=3 && f[0]=="OK") { ok=true; g_sbBal=StringToDouble(f[2]); continue; }
      if(k<10 || (f[0]!="POS" && f[0]!="PEND")) continue;
      int j = ArraySize(L); ArrayResize(L, j+1);
      L[j].kind=f[0]; L[j].id=f[1]; L[j].mk=f[2]; L[j].side=f[3]; L[j].a=StringToDouble(f[4]); L[j].b=StringToDouble(f[5]); L[j].c=StringToDouble(f[6]);
      if(f[0]=="POS") { L[j].d=StringToDouble(f[7]); L[j].t1=StringToInteger(f[8]); L[j].part=f[9]; }
      else { L[j].t1=StringToInteger(f[7]); L[j].d=StringToDouble(f[8]); L[j].t2=StringToInteger(f[9]); }
     }
   if(!ok) { g_status = "the server reply was not understood"; return false; }
   return true;
  }
bool Listed(const string id) { for(int i=0;i<ArraySize(L);i++) if(L[i].id==id) return true; return false; }
// a filled pullback position "sb-P-<mk>-<t>" comes from the order "sb-pb-<mk>-<t>"
string PendIdOf(const string posId) { if(StringFind(posId, "sb-P-")!=0) return ""; return "sb-pb-" + StringSubstr(posId, 5); }

//---------------------------------------------------------------- one sync
void Sync()
  {
   if(!Fetch()) return;
   g_lastOk = TimeCurrent();
   g_brokerOff = (int)MathRound((double)(TimeTradeServer() - TimeGMT()) / 3600.0) * 3600;
   long now = (long)TimeGMT();
   bool changed = false;

   // the very first start: everything the Superbot already holds is skipped (only new trades are copied)
   if(g_fresh)
     {
      for(int i=0;i<ArraySize(L);i++) if(Find(L[i].id)<0) Add(L[i].id, 0, "");
      g_fresh = false; Save(); g_status = "in sync (first start: open Superbot trades skipped)";
      Print("SuperbotMirror: first start, ", ArraySize(L), " trades/orders already open on the Superbot are skipped; new ones will be copied.");
      return;
     }

   // 1) waiting pullback orders
   for(int i=0;i<ArraySize(L);i++)
     {
      if(L[i].kind!="PEND" || Find(L[i].id)>=0) continue;
      string sym = Resolve(L[i].mk);
      int r = Add(L[i].id, 0, sym); changed = true;
      if(sym=="") continue;
      bool buy = L[i].side=="BUY";
      double off = Gap(sym, PERIOD_H1, L[i].t1, L[i].d);
      double lim = Norm(sym, L[i].a + off), sl = Norm(sym, L[i].b + off);
      double ask = SymbolInfoDouble(sym, SYMBOL_ASK), bid = SymbolInfoDouble(sym, SYMBOL_BID);
      string why = ""; double lots = Size(sym, buy, lim, sl, L[i].c, why);
      if(lots<=0) { Print("SuperbotMirror: pullback order ", L[i].id, " skipped: ", why); continue; }
      trade.SetTypeFillingBySymbol(sym);
      bool okk;
      if(buy ? ask <= lim : bid >= lim) okk = buy ? trade.Buy(lots, sym, 0, sl, 0, Tag(L[i].id)) : trade.Sell(lots, sym, 0, sl, 0, Tag(L[i].id));   // already past the level: in now
      else okk = buy ? trade.BuyLimit(lots, lim, sym, sl, 0, ORDER_TIME_GTC, 0, Tag(L[i].id)) : trade.SellLimit(lots, lim, sym, sl, 0, ORDER_TIME_GTC, 0, Tag(L[i].id));
      if(!okk || trade.ResultOrder()==0) { Print("SuperbotMirror: pullback order ", L[i].id, " failed: ", trade.ResultRetcodeDescription()); continue; }
      R[r].st=1; R[r].tk=trade.ResultOrder(); R[r].off=off; R[r].vol0=lots;
      Print("SuperbotMirror: pullback ", L[i].side, " ", sym, " ", DoubleToString(lots,2), " lots at ", DoubleToString(lim,(int)SymbolInfoInteger(sym,SYMBOL_DIGITS)), ", stop ", DoubleToString(sl,(int)SymbolInfoInteger(sym,SYMBOL_DIGITS)));
     }

   // 2) the Superbot's open trades
   for(int i=0;i<ArraySize(L);i++)
     {
      if(L[i].kind!="POS") continue;
      string id = L[i].id;
      int r = Find(id);
      // a filled pullback: take over the order's record
      string pid = PendIdOf(id);
      if(r<0 && pid!="") { int q = Find(pid); if(q>=0) { R[q].id = id; r = q; changed = true; } }
      if(r>=0 && R[r].st==0) continue;          // skipped
      if(r>=0 && R[r].st==3) continue;          // finished here (stopped out here first)
      string sym = r>=0 && R[r].sym!="" ? R[r].sym : Resolve(L[i].mk);
      if(sym=="") { if(r<0) { Add(id, 0, ""); changed=true; } continue; }
      bool buy = L[i].side=="BUY";
      ulong pt = 0;

      if(r>=0 && R[r].st==1)
        {
         // the order here: filled? still waiting (the Superbot's price reached the level, the broker's did not)?
         if(PosById(R[r].tk, pt)) { R[r].st=2; R[r].miss=0; R[r].at=now; changed=true; }
         else if(OrderSelect(R[r].tk)) { trade.OrderDelete(R[r].tk); R[r].st=3; R[r].at=now; changed=true; r=-1; }   // open it as a new trade below
         else { R[r].st=3; R[r].at=now; changed=true; continue; }   // filled and already stopped out here
         if(r<0) { int k=Find(id); if(k>=0) R[k].id = id + "#order"; }
        }

      if(r<0)
        {
         // new to this EA: adopt a position left from an older run (same tag), else open it if still fresh
         if(PosByTag(Tag(id), pt) || (pid!="" && PosByTag(Tag(pid), pt)))
           {
            r = Add(id, 2, sym); PositionSelectByTicket(pt);
            R[r].tk=(ulong)PositionGetInteger(POSITION_IDENTIFIER); R[r].vol0=PositionGetDouble(POSITION_VOLUME); R[r].off=PositionGetDouble(POSITION_PRICE_OPEN)-L[i].a; changed=true;
           }
         else
           {
            r = Add(id, 0, sym); changed = true;
            if(now - L[i].t1 > MaxAgeMin*60) { Print("SuperbotMirror: ", id, " opened ", (now-L[i].t1)/60, " min ago: skipped (MaxAgeMin ", MaxAgeMin, ")"); continue; }
            double off = Gap(sym, PERIOD_M1, L[i].t1, L[i].a);
            double sl = Norm(sym, L[i].b + off);
            double px = buy ? SymbolInfoDouble(sym, SYMBOL_ASK) : SymbolInfoDouble(sym, SYMBOL_BID);
            double dist0 = MathAbs(L[i].a - L[i].b), left = buy ? px - sl : sl - px;
            if(dist0<=0 || left < MinStopLeft * dist0) { Print("SuperbotMirror: ", id, " skipped: the price already moved too far toward the stop"); continue; }
            string why = ""; double lots = Size(sym, buy, px, sl, L[i].d, why);
            if(lots<=0) { Print("SuperbotMirror: ", id, " skipped: ", why); continue; }
            trade.SetTypeFillingBySymbol(sym);
            bool okk = buy ? trade.Buy(lots, sym, 0, sl, 0, Tag(id)) : trade.Sell(lots, sym, 0, sl, 0, Tag(id));
            if(!okk || trade.ResultOrder()==0) { Print("SuperbotMirror: ", id, " failed: ", trade.ResultRetcodeDescription()); continue; }
            R[r].st=2; R[r].tk=trade.ResultOrder(); R[r].off=off; R[r].vol0=lots;
            Print("SuperbotMirror: ", L[i].side, " ", sym, " ", DoubleToString(lots,2), " lots (", L[i].part, " part, ", DoubleToString(L[i].d*RiskScale,2), "% risk), stop ", DoubleToString(sl,(int)SymbolInfoInteger(sym,SYMBOL_DIGITS)));
            continue;
           }
        }

      // manage it: stop and part closes follow the Superbot
      if(R[r].st!=2) continue;
      R[r].miss = 0;
      if(!PosById(R[r].tk, pt)) { R[r].st=3; R[r].at=now; changed=true; continue; }   // stopped out here
      PositionSelectByTicket(pt);
      double cur = PositionGetDouble(POSITION_SL), vol = PositionGetDouble(POSITION_VOLUME);
      double want = Norm(sym, L[i].b + R[r].off);
      double ts = SymbolInfoDouble(sym, SYMBOL_TRADE_TICK_SIZE);
      double px = buy ? SymbolInfoDouble(sym, SYMBOL_BID) : SymbolInfoDouble(sym, SYMBOL_ASK);
      double minGap = SymbolInfoInteger(sym, SYMBOL_TRADE_STOPS_LEVEL) * SymbolInfoDouble(sym, SYMBOL_POINT);
      bool better = cur<=0 || (buy ? want > cur + ts/2 : want < cur - ts/2);
      bool valid = buy ? want < px - minGap : want > px + minGap;
      if(better && valid) { if(trade.PositionModify(pt, want, PositionGetDouble(POSITION_TP))) Print("SuperbotMirror: ", sym, " stop moved to ", DoubleToString(want,(int)SymbolInfoInteger(sym,SYMBOL_DIGITS))); }
      else if(better && !valid) { trade.PositionClose(pt); Print("SuperbotMirror: ", sym, " the Superbot's new stop is already passed here: closed"); R[r].st=3; R[r].at=now; changed=true; continue; }
      double keep = LotsDown(sym, R[r].vol0 * L[i].c + 1e-9), step = SymbolInfoDouble(sym, SYMBOL_VOLUME_STEP);
      if(keep < SymbolInfoDouble(sym, SYMBOL_VOLUME_MIN)) keep = SymbolInfoDouble(sym, SYMBOL_VOLUME_MIN);
      if(vol - keep >= step - 1e-9 && L[i].c < 0.999) { if(trade.PositionClosePartial(pt, LotsDown(sym, vol-keep))) Print("SuperbotMirror: ", sym, " part closed, ", DoubleToString(keep,2), " lots left"); }
     }

   // 3) gone from the Superbot: close here (after two polls in a row, so a slow server run cannot close a trade by mistake)
   for(int r=0;r<ArraySize(R);r++)
     {
      if(R[r].st!=1 && R[r].st!=2) continue;
      if(Listed(R[r].id)) continue;
      // a pullback order whose position the Superbot now lists under its new id is handled above next poll
      if(StringFind(R[r].id, "sb-pb-")==0 && Listed("sb-P-" + StringSubstr(R[r].id, 6))) continue;
      R[r].miss++; changed = true;
      if(R[r].miss < 2) continue;
      ulong pt = 0;
      if(R[r].st==1 && OrderSelect(R[r].tk)) { trade.OrderDelete(R[r].tk); Print("SuperbotMirror: pullback order ", R[r].sym, " cancelled (the Superbot dropped it)"); }
      else if(PosById(R[r].tk, pt)) { trade.PositionClose(pt); Print("SuperbotMirror: ", R[r].sym, " closed (the Superbot closed it)"); }
      R[r].st=3; R[r].at=now;
     }
   if(changed) Save();
   g_status = "in sync";
  }

//---------------------------------------------------------------- one copy per terminal
bool Owner()
  {
   string gv = "SBM_owner_" + IntegerToString(Magic), gt = gv + "_t";
   double me = (double)(ChartID() % 1000000007), t = (double)TimeLocal();
   if(GlobalVariableCheck(gv) && GlobalVariableGet(gv)!=me && t - GlobalVariableGet(gt) < 3*PollSeconds) return false;
   GlobalVariableSet(gv, me); GlobalVariableSet(gt, t); return true;
  }

void Show()
  {
   int pos=0, ord=0;
   for(int i=0;i<ArraySize(R);i++) { if(R[i].st==2) pos++; if(R[i].st==1) ord++; }
   Comment("Superbot mirror  |  ", g_status, "\n",
           "Last sync: ", g_lastOk>0 ? TimeToString(g_lastOk, TIME_DATE|TIME_SECONDS) : "-", "  (server time)\n",
           "Superbot balance: $", DoubleToString(g_sbBal, 2), "   This account: ", DoubleToString(AccountInfoDouble(ACCOUNT_BALANCE), 2), " ", AccountInfoString(ACCOUNT_CURRENCY), "\n",
           "Copied trades open: ", pos, "   Pullback orders waiting: ", ord, "   Risk scale: ", DoubleToString(RiskScale, 2), "\n",
           g_unmapped=="" ? "" : "No symbol here for: " + g_unmapped);
  }

//+------------------------------------------------------------------+
int OnInit()
  {
   if(StringLen(AgentToken) < 8) { Alert("SuperbotMirror: paste the agent token in the EA inputs."); return(INIT_PARAMETERS_INCORRECT); }
   if(DemoOnly && AccountInfoInteger(ACCOUNT_TRADE_MODE) != ACCOUNT_TRADE_MODE_DEMO) { Alert("SuperbotMirror: this is not a demo account, so the EA will not run (DemoOnly is on)."); return(INIT_FAILED); }
   if(AccountInfoInteger(ACCOUNT_MARGIN_MODE) != ACCOUNT_MARGIN_MODE_RETAIL_HEDGING) Alert("SuperbotMirror: this account is not a hedging account; trades on the same symbol may merge.");
   trade.SetExpertMagicNumber(Magic);
   trade.SetDeviationInPoints(50);
   Load();
   // every Superbot market, matched to this broker's symbol now (each line goes to the Experts tab)
   string mks[] = {"SPX","DJI","NASDAQ","GOLD","SILVER","BTC","DXY","EURUSD","USDJPY","GBPUSD","OIL","COPPER","ETH","NVDA","AAPL","MSFT","AMZN","DAX","NI225","AUDUSD",
                   "TSLA","GOOGL","META","AVGO","AMD","NFLX","RUT","UKX","SX5E","CAC","SMI","ASX","HSI","BRENT","PLAT","USDCAD","NZDUSD","USDCHF","EURJPY","GBPJPY","SOL"};
   int okc = 0;
   for(int i=0;i<ArraySize(mks);i++) if(Resolve(mks[i])!="") okc++;
   Print("SuperbotMirror: ", okc, " of ", ArraySize(mks), " Superbot markets found on this account", g_unmapped=="" ? "" : "; missing: " + g_unmapped);
   EventSetTimer(5);                     // the first check 5 s after start, then every PollSeconds
   Show();
   return(INIT_SUCCEEDED);
  }
void OnDeinit(const int reason) { EventKillTimer(); Comment(""); }
bool g_firstTick = true;
void OnTimer()
  {
   if(g_firstTick) { g_firstTick = false; EventKillTimer(); EventSetTimer(MathMax(15, PollSeconds)); }
   if(!Owner()) { g_status = "idle (another chart runs the mirror)"; Show(); return; }
   if(!TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) || !MQLInfoInteger(MQL_TRADE_ALLOWED)) { g_status = "press AutoTrading (and allow algo trading in the EA's settings)"; Show(); return; }
   Sync();
   Show();
  }
void OnTick() {}
