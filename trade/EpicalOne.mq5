//+------------------------------------------------------------------------+
//| EpicalOne.mq5                                                          |
//| One bot, everything inside: rules, sizes, exits and safety limits run  |
//| in this file. It never takes orders from the internet, uses no DLL.    |
//| Only the zones rule needs the internet: public Binance candles, read   |
//| only. Without them it takes no zones trades; all else works offline.   |
//|                                                                        |
//| Confidence 0-10: 60% backtest of the rule, 40% a locked model that     |
//| reads the signal. Rules without order flow: the backtest alone. Under  |
//| MinConfidence nothing is traded. 8 was chosen on results to Aug 2026.  |
//|                                                                        |
//| Rules (each has an on/off switch):                                     |
//|  big   BTC, ETH 1-hour: candle body over 2.5 ATR -> follow it. Stop    |
//|        2 ATR, out after 20 candles. Not at weekends, not when          |
//|        volatility is in its top third.                                 |
//|  dip   6 stock indices, daily, buys only: close under the lowest low   |
//|        of the 20 days before. Stop 2 ATR, target the same distance,    |
//|        out after 20 days.                                              |
//|  open  Nasdaq: break of the first 5 minutes from 09:30 New York, side  |
//|        from the overnight range and the 20-day trend. Out at 16:00.    |
//|        OFF by default: it made about nothing in 2022-24.               |
//|  will  Nasdaq: 09:30 open +/- half of yesterday's range, only with     |
//|        daily Williams %R. Stop and target half that range. Out 16:00.  |
//|  zone  Gold, silver, oil 1-hour: order flow at yesterday's key prices. |
//|        The stop moves behind trapped traders, out after 48 hours.      |
//| Left out on purpose, they lost in long tests with real costs: Chart    |
//| reader 5, A+ V1/V2 extras, EWP, pullback orders, Dollar, RSI flips.    |
//|                                                                        |
//| Safety: every order carries its stop loss at the broker, so a dead PC  |
//| or line never leaves a trade without one. Day, week and total loss     |
//| limits, a cap on open risk, spread, margin and price-age checks.       |
//+------------------------------------------------------------------------+
#property copyright "Epical Studio"
#property version   "1.10"
#property description "One bot with strict risk limits that only takes high-confidence trades. Demo account by default."
#include <Trade\Trade.mqh>

input group "Security"
input long   LiveAccount    = 0;      // Real money: type this account's number. 0 = demo accounts only
input long   Magic          = 26122901; // Tags this EA's trades. Do not change while trades are open
input group "Confidence"
input double MinConfidence  = 8.0;    // Only trade at this confidence or higher (0-10). 8 = high
input group "Risk"
input double RiskScale      = 1.0;    // 1 = normal risk, 0.5 = half
input double MaxTradeRisk   = 1.5;    // Never risk more than this % of the wallet on one trade
input double MaxOpenRisk    = 4.0;    // Never more than this % at risk in all trades together
input double MaxGroupRisk   = 2.5;    // Never more than this % at risk in one group (crypto, indices, metals, energy)
input double DayStop        = 3.0;    // No new trades today after losing this %
input double DayClose       = 5.0;    // Close everything after losing this % in one day
input double WeekStop       = 6.0;    // No new trades this week after losing this %
input double MaxFall        = 15.0;   // Close everything and stay off after falling this % from the best
input int    MaxTradesDay   = 8;      // At most this many new trades a day
input double MaxSpreadShare = 16.0;   // Skip when the spread is more than this % of the stop
input group "Rules"
input bool   UseBig         = true;   // BTC and ETH big candle
input double BigRisk        = 1.0;    //   risk %
input bool   UseDip         = true;   // Index daily dip
input double DipRisk        = 0.5;    //   risk %
input bool   UseOpen        = false;  // Nasdaq opening break. OFF: about zero in 2022-24
input double OpenRisk       = 0.5;    //   risk %
input bool   UseWill        = true;   // Nasdaq Williams breakout
input double WillRisk       = 0.5;    //   risk %
input bool   UseZone        = true;   // Gold, silver, oil: order flow at yesterday's prices
input double ZoneRisk       = 1.0;    //   risk %
input group "Other"
input string SymbolMap      = "";     // Broker names if not found, e.g. "NASDAQ=USTEC;BTC=BTCUSD"
input bool   Push           = true;   // Phone messages (set your MetaQuotes ID in Tools > Options > Notifications)
input string ReportUrl      = "";     // Optional: website address that shows this account. One way only: answers are ignored
input string ReportToken    = "";     // Optional: token for that address
input group "Strategy tester only"
input int    TestWipeHours  = 0;      // Forget everything every N hours, as after a crash
input bool   TestNoData     = false;  // Every third day without order-flow data
input int    TestStripHours = 0;      // Remove a stop loss every N hours, to see it come back

#define VER "EO 1.10"
CTrade trade;
bool g_test = false;

struct Rec { string rule, mk, sym; long key; int st; ulong tk; double dist, sl, conf; long next; string why; long at; };   // st: 0 skipped, 1 order, 2 trade, 3 done
Rec R[];
string IdOf(const string rule, const string mk, long key) { return "EO " + rule + " " + mk + " " + IntegerToString(key); }
bool ParseId(const string c, string &rule, string &mk, long &key) { string f[]; int n=StringSplit(c, ' ', f); if((n!=4 && n!=5) || f[0]!="EO") return false; rule=f[1]; mk=f[2]; key=StringToInteger(f[3]); return key>0; }
/** Confidence is the last word of the trade comment, times ten. -1 = a trade of version 1.00. */
double ConfIn(const string c) { string f[]; return StringSplit(c, ' ', f)==5 ? StringToInteger(f[4])/10.0 : -1; }
bool SameId(const string c, const string id) { return c==id || StringFind(c, id+" ")==0; }
/** Backtest scores of the rules that need no order flow (XM data 2022 to Dec 2026, mt5/tester/rule_conf.py). */
double RuleConf(const string rule) { return rule=="big" ? 10.0 : rule=="dip" ? 8.5 : rule=="will" ? 8.2 : rule=="open" || rule=="openS" ? 2.9 : 0; }
int Find(const string rule, const string mk, long key) { for(int i=0;i<ArraySize(R);i++) if(R[i].key==key && R[i].rule==rule && R[i].mk==mk) return i; return -1; }
int Add(const string rule, const string mk, long key, const string sym, const string why="")
  {
   int n=ArraySize(R); if(n>400) { for(int i=0;i<n;i++) if(R[i].st==0 || R[i].st==3) { ArrayRemove(R, i, 1); n--; if(n<300) break; i--; } n=ArraySize(R); }
   ArrayResize(R, n+1); R[n].rule=rule; R[n].mk=mk; R[n].key=key; R[n].sym=sym; R[n].st=0; R[n].tk=0; R[n].dist=0; R[n].sl=0; R[n].conf=RuleConf(rule); R[n].next=0; R[n].why=why; R[n].at=UtcNow();
   if(why!="") Print("EpicalOne: ", rule, " ", mk, " skipped: ", why);
   return n;
  }

//---------------------------------------------------------------- messages
void Tell(const string s, bool loud=true) { Print("EpicalOne: ", s); if(!g_test && loud) { Alert("EpicalOne: ", s); if(Push && TerminalInfoInteger(TERMINAL_NOTIFICATIONS_ENABLED)) SendNotification(StringSubstr("EpicalOne: " + s, 0, 250)); } }

//---------------------------------------------------------------- clocks. EU summer: last Sundays of Mar/Oct; US: 2nd Sunday of Mar to 1st of Nov
long NthSunday(int y, int m, int nth)   // nth 0 = the last one
  {
   MqlDateTime d; ZeroMemory(d); d.year=y; d.mon=m; d.day=1; datetime t=StructToTime(d); TimeToStruct(t, d);
   long s=(long)t + ((7-d.day_of_week)%7)*86400; if(nth>0) return s + (nth-1)*7*86400;
   while(true) { MqlDateTime e; TimeToStruct((datetime)(s+7*86400), e); if(e.mon!=m) break; s+=7*86400; }
   return s;
  }
int EetOff(long utc) { MqlDateTime d; TimeToStruct((datetime)utc, d); return utc>=NthSunday(d.year,3,0)+3600 && utc<NthSunday(d.year,10,0)+3600 ? 10800 : 7200; }
int NyOff(long utc)  { MqlDateTime d; TimeToStruct((datetime)utc, d); return utc>=NthSunday(d.year,3,2)+7*3600 && utc<NthSunday(d.year,11,1)+6*3600 ? -14400 : -18000; }
bool g_eet = true; int g_off = 0; bool g_clockBad = false;
long Srv() { return g_test ? (long)TimeCurrent() : (long)TimeTradeServer(); }
long SrvToUtc(long srv) { return srv - (g_eet ? EetOff(srv-7200) : g_off); }
long UtcToSrv(long utc) { return utc + (g_eet ? EetOff(utc) : g_off); }
long UtcNow() { return SrvToUtc(Srv()); }
long Ny(long utc) { return utc + NyOff(utc); }
/** XM and IC Markets servers run on EET. Any other server: the offset comes from this PC's clock, which must then be right. */
void Clocks()
  {
   if(g_test) { g_eet=true; return; }
   long diff=(long)TimeTradeServer()-(long)TimeGMT(); g_off=(int)MathRound(diff/1800.0)*1800; string co=AccountInfoString(ACCOUNT_COMPANY)+" "+AccountInfoString(ACCOUNT_SERVER); StringToUpper(co);
   bool known=StringFind(co,"XM")>=0 || StringFind(co,"TRADING POINT")>=0 || StringFind(co,"ICMARKETS")>=0 || StringFind(co,"RAW TRADING")>=0 || StringFind(co,"IC MARKETS")>=0;
   g_eet = known || g_off==EetOff((long)TimeGMT()); g_clockBad = !known && MathAbs(diff-g_off)>300;
  }

//---------------------------------------------------------------- markets
string Cands(const string mk)
  {
   if(mk=="SPX")    return "US500Cash,US500,SP500,SPX500";
   if(mk=="DJI")    return "US30Cash,US30,DJ30,WS30";
   if(mk=="NASDAQ") return "US100Cash,USTEC,NAS100,US100";
   if(mk=="BTC")    return "BTCUSD";
   if(mk=="ETH")    return "ETHUSD";
   if(mk=="DAX")    return "GER40Cash,DE40,GER40,DE30";
   if(mk=="NI225")  return "JP225Cash,JP225";
   if(mk=="UKX")    return "UK100Cash,UK100";
   if(mk=="GOLD")   return "GOLD,XAUUSD";
   if(mk=="SILVER") return "SILVER,XAGUSD";
   if(mk=="OIL")    return "OILCash,XTIUSD,USOIL,WTI";
   return mk;
  }
bool Tradeable(const string s) { bool custom=false; return SymbolExist(s, custom) && !custom && SymbolInfoInteger(s, SYMBOL_TRADE_MODE)==SYMBOL_TRADE_MODE_FULL; }
string g_mapK[], g_mapV[], g_missing="";
string Resolve(const string mk)
  {
   for(int i=0;i<ArraySize(g_mapK);i++) if(g_mapK[i]==mk) return g_mapV[i];
   string found="", pairs[]; int np=StringSplit(SymbolMap, ';', pairs);
   for(int i=0;i<np && found=="";i++) { string kv[]; if(StringSplit(pairs[i], '=', kv)==2) { string k=kv[0], v=kv[1]; StringTrimLeft(k); StringTrimRight(k); StringTrimLeft(v); StringTrimRight(v); if(k==mk && Tradeable(v)) found=v; } }
   string c[]; int nc=StringSplit(Cands(mk), ',', c);
   for(int i=0;i<nc && found=="";i++) if(Tradeable(c[i])) found=c[i];
   for(int i=0;i<nc && found=="";i++) for(int j=0;j<SymbolsTotal(false) && found=="";j++) { string s=SymbolName(j,false); if(StringFind(s,c[i])==0 && StringLen(s)<=StringLen(c[i])+4 && Tradeable(s)) found=s; }
   if(found!="") SymbolSelect(found, true); else g_missing += (g_missing==""?"":", ")+mk;
   int n=ArraySize(g_mapK); ArrayResize(g_mapK, n+1); ArrayResize(g_mapV, n+1); g_mapK[n]=mk; g_mapV[n]=found;
   Print("EpicalOne: ", mk, " -> ", found=="" ? "not found here (add it in SymbolMap)" : found); return found;
  }
string GroupOf(const string mk) { return mk=="BTC" || mk=="ETH" ? "crypto" : mk=="GOLD" || mk=="SILVER" ? "metals" : mk=="OIL" ? "energy" : "index"; }

//---------------------------------------------------------------- broker helpers
double Norm(const string sym, double p) { double ts=SymbolInfoDouble(sym, SYMBOL_TRADE_TICK_SIZE); if(ts<=0) ts=SymbolInfoDouble(sym, SYMBOL_POINT); return NormalizeDouble(MathRound(p/ts)*ts, (int)SymbolInfoInteger(sym, SYMBOL_DIGITS)); }
double LotsDown(const string sym, double lots) { double st=SymbolInfoDouble(sym, SYMBOL_VOLUME_STEP); if(st<=0) st=0.01; return NormalizeDouble(MathFloor(lots/st+1e-9)*st, 2); }
double LossPerLot(const string sym, bool buy, double price, double sl) { double p=0; if(!OrderCalcProfit(buy?ORDER_TYPE_BUY:ORDER_TYPE_SELL, sym, 1.0, price, sl, p)) return 0; return MathAbs(p); }
bool PosOf(ulong ident, ulong &t) { for(int i=PositionsTotal()-1;i>=0;i--) { t=PositionGetTicket(i); if(t>0 && (ulong)PositionGetInteger(POSITION_IDENTIFIER)==ident) return true; } t=0; return false; }
bool MinePos(int i, ulong &t) { t=PositionGetTicket(i); return t>0 && PositionGetInteger(POSITION_MAGIC)==Magic; }
bool MineOrd(int i, ulong &t) { t=OrderGetTicket(i); return t>0 && OrderGetInteger(ORDER_MAGIC)==Magic; }
bool IsBuyOrd(long type) { return type==ORDER_TYPE_BUY_LIMIT || type==ORDER_TYPE_BUY_STOP; }
/** Money lost if every stop is hit now; grp "" = all. A trade without a stop counts as the biggest allowed risk. */
double RiskNow(const string grp)
  {
   double sum=0, bal=AccountInfoDouble(ACCOUNT_BALANCE), openB=0, openS=0; ulong t; string rule, mk; long key;
   for(int i=PositionsTotal()-1;i>=0;i--)
     {
      if(!MinePos(i,t)) continue; string s=PositionGetString(POSITION_SYMBOL); bool known=ParseId(PositionGetString(POSITION_COMMENT), rule, mk, key); if(!known) mk=MkOfSym(s);
      if(grp!="" && GroupOf(mk)!=grp) continue;
      bool buy=PositionGetInteger(POSITION_TYPE)==POSITION_TYPE_BUY; double sl=PositionGetDouble(POSITION_SL), op=PositionGetDouble(POSITION_PRICE_OPEN);
      if(sl<=0) sum+=bal*MaxTradeRisk/100; else if(buy ? sl<op : sl>op) sum+=LossPerLot(s,buy,op,sl)*PositionGetDouble(POSITION_VOLUME);
     }
   for(int i=OrdersTotal()-1;i>=0;i--)
     {
      if(!MineOrd(i,t)) continue; string s=OrderGetString(ORDER_SYMBOL); if(!ParseId(OrderGetString(ORDER_COMMENT), rule, mk, key)) { mk=MkOfSym(s); rule=""; }
      if(grp!="" && GroupOf(mk)!=grp) continue;
      bool buy=IsBuyOrd(OrderGetInteger(ORDER_TYPE)); double v=LossPerLot(s,buy,OrderGetDouble(ORDER_PRICE_OPEN),OrderGetDouble(ORDER_SL))*OrderGetDouble(ORDER_VOLUME_CURRENT);
      if(rule=="open" || rule=="openS") { if(buy) openB+=v; else openS+=v; } else sum+=v;      // two sides of the opening break: only one can fill
     }
   return sum+MathMax(openB,openS);
  }
string MkOfSym(const string s) { for(int i=0;i<ArraySize(g_mapV);i++) if(g_mapV[i]==s) return g_mapK[i]; return s; }
double PriceAge(const string sym) { MqlTick k; if(!SymbolInfoTick(sym,k)) return 1e9; return (double)(Srv()-(long)k.time); }

//---------------------------------------------------------------- limits. Kept in terminal variables and in a file; the stricter one wins
string Var(const string n) { return "EO_"+IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN))+"_"+IntegerToString(Magic)+"_"+n; }
double g_peak=0, g_dayRef=0, g_weekRef=0; long g_day=0, g_week=0, g_lastFund=0; bool g_halt=false, g_pause=false, g_flat=false, g_dayHit=false, g_weekHit=false, g_loaded=false; int g_nDay=0; string g_flatWhy="";
string StateFile() { return Var("state")+".txt"; }
string StateLine() { return StringFormat("%.2f|%.2f|%.2f|%I64d|%I64d|%I64d|%d|%d|%d|%d|%d|%d", g_peak, g_dayRef, g_weekRef, g_day, g_week, g_lastFund, g_halt?1:0, g_pause?1:0, g_dayHit?1:0, g_weekHit?1:0, g_nDay, g_flat?1:0); }
uint Sum32(const string s) { uint h=2166136261; for(int i=0;i<StringLen(s);i++) { h^=(uint)StringGetCharacter(s,i); h*=16777619; } return h; }
string g_saved="";
void Save()
  {
   if(g_test) return; string s=StateLine(); if(s==g_saved) return;
   GlobalVariableSet(Var("peak"), g_peak); GlobalVariableSet(Var("halt"), g_halt?1:0); GlobalVariableSet(Var("pause"), g_pause?1:0); GlobalVariablesFlush();
   int h=FileOpen(StateFile()+".new", FILE_WRITE|FILE_TXT|FILE_ANSI); if(h==INVALID_HANDLE) { static long w=0; if(UtcNow()-w>3600) { w=UtcNow(); Tell("cannot write its state file: check the disk"); } return; }
   FileWriteString(h, s+"|"+IntegerToString(Sum32(s))); FileFlush(h); FileClose(h);
   if(FileMove(StateFile()+".new", 0, StateFile(), FILE_REWRITE)) g_saved=s;      // written beside the old one first: a power cut cannot leave half a file
  }
bool LoadState()
  {
   bool ok=false; int h=FileOpen(StateFile(), FILE_READ|FILE_TXT|FILE_ANSI);
   if(h!=INVALID_HANDLE)
     {
      string s=FileReadString(h), f[]; FileClose(h); int n=StringSplit(s,'|',f);
      if(n==13) { string body=StringSubstr(s,0,StringLen(s)-StringLen(f[12])-1); if(IntegerToString(Sum32(body))==f[12]) { ok=true; g_peak=StringToDouble(f[0]); g_dayRef=StringToDouble(f[1]); g_weekRef=StringToDouble(f[2]); g_day=StringToInteger(f[3]); g_week=StringToInteger(f[4]); g_lastFund=StringToInteger(f[5]); g_halt=f[6]=="1"; g_pause=f[7]=="1"; g_dayHit=f[8]=="1"; g_weekHit=f[9]=="1"; g_nDay=(int)StringToInteger(f[10]); if(f[11]=="1") { g_flat=true; g_flatWhy="started before the restart"; } } }
      if(!ok) Tell("its state file was damaged; it starts again from the terminal's memory");
     }
   if(GlobalVariableCheck(Var("peak"))) { g_peak=MathMax(g_peak, GlobalVariableGet(Var("peak"))); if(GlobalVariableGet(Var("halt"))>0) g_halt=true; if(GlobalVariableGet(Var("pause"))>0) g_pause=true; }
   return ok;
  }
/** Money put in or taken out is not profit or loss: move the marks with it. Only deals after the first start count, so a slow history load cannot look like a deposit. */
bool g_funds = true;
void Funds()
  {
   if(!g_funds) return; if(g_lastFund<=0) { g_lastFund=Srv(); return; }
   if(!HistorySelect((datetime)(g_lastFund-3*86400),(datetime)(Srv()+86400))) return; long last=g_lastFund; double add=0;
   for(int i=HistoryDealsTotal()-1;i>=0;i--) { ulong d=HistoryDealGetTicket(i); long at=(long)HistoryDealGetInteger(d,DEAL_TIME_MSC)/1000, ty=HistoryDealGetInteger(d,DEAL_TYPE); if(at<=g_lastFund || (ty!=DEAL_TYPE_BALANCE && ty!=DEAL_TYPE_CREDIT && ty!=DEAL_TYPE_BONUS)) continue; add+=HistoryDealGetDouble(d,DEAL_PROFIT); last=MathMax(last,at); }
   if(add!=0) { g_peak=MathMax(0,g_peak+add); g_dayRef=MathMax(0,g_dayRef+add); g_weekRef=MathMax(0,g_weekRef+add); g_lastFund=last; Tell(StringFormat("%s of $%.2f seen: the loss limits moved with it", add>0?"deposit":"withdrawal", MathAbs(add))); }
  }
int Mine() { ulong t; int n=0; for(int i=PositionsTotal()-1;i>=0;i--) if(MinePos(i,t)) n++; for(int i=OrdersTotal()-1;i>=0;i--) if(MineOrd(i,t)) n++; return n; }
void Flat(const string why) { if(!g_flat) { g_flat=true; g_flatWhy=why; Tell("closing everything: "+why); } }
void Limits()
  {
   double eq=AccountInfoDouble(ACCOUNT_EQUITY), bal=AccountInfoDouble(ACCOUNT_BALANCE); if(eq<=0 || bal<=0) return;       // not connected yet
   static long up=0; if(!g_test && !TerminalInfoInteger(TERMINAL_CONNECTED)) { up=0; return; } if(up==0) up=UtcNow();
   Funds();
   long day=UtcNow()/86400, week=(day+3)/7;                                                                               // weeks start on Monday
   if(week!=g_week) { g_week=week; g_weekRef=eq; g_weekHit=false; }
   if(day!=g_day)   { g_day=day; g_dayRef=eq; g_dayHit=false; g_nDay=0; }
   g_peak=MathMax(g_peak, MathMin(eq,bal));
   // a limit counts when it holds for 10 seconds, and not in the first 30 after a connection: a withdrawal must not look like a loss
   static long hit=0; bool low=(!g_halt && eq<=g_peak*(1-MaxFall/100)) || (!g_dayHit && eq<=g_dayRef*(1-DayStop/100)) || (!g_weekHit && eq<=g_weekRef*(1-WeekStop/100)) || eq<=g_dayRef*(1-DayClose/100);
   if(!low) hit=0; else if(hit==0) hit=UtcNow();
   if(g_halt && !g_flat && Mine()>0) Flat("the total loss limit was reached before");          // e.g. after a restart
   if(!low || UtcNow()-hit<10 || (!g_test && UtcNow()-up<30)) { Save(); return; }
   if(!g_halt && eq<=g_peak*(1-MaxFall/100)) { g_halt=true; Flat(StringFormat("the account fell %.0f%% from its best ($%.2f). The bot is OFF until you press Restart", MaxFall, g_peak)); }
   if(!g_dayHit && eq<=g_dayRef*(1-DayStop/100)) { g_dayHit=true; CancelOrders("day limit"); Tell(StringFormat("day limit: down %.1f%% today. No new trades until tomorrow (00:00 UTC)", DayStop)); }
   static long closedDay=0; if(closedDay!=day && eq<=g_dayRef*(1-DayClose/100)) { closedDay=day; g_dayHit=true; Flat(StringFormat("down %.1f%% in one day", DayClose)); }
   if(!g_weekHit && eq<=g_weekRef*(1-WeekStop/100)) { g_weekHit=true; CancelOrders("week limit"); Tell(StringFormat("week limit: down %.1f%% this week. No new trades until Monday", WeekStop)); }
   Save();
  }
/** Why no new trade may be opened now, or "". */
string Block()
  {
   if(g_halt) return "off after the total loss limit"; if(g_flat) return "closing everything"; if(g_pause) return "paused by hand";
   if(g_dayHit) return "day loss limit"; if(g_weekHit) return "week loss limit"; if(g_nDay>=MaxTradesDay) return "enough trades today";
   if(g_clockBad) return "this PC's clock is wrong";
   if(!g_test && !TerminalInfoInteger(TERMINAL_CONNECTED)) return "no connection to the broker";
   if(!TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) || !MQLInfoInteger(MQL_TRADE_ALLOWED) || !AccountInfoInteger(ACCOUNT_TRADE_ALLOWED) || !AccountInfoInteger(ACCOUNT_TRADE_EXPERT)) return "algo trading is switched off";
   double ml=AccountInfoDouble(ACCOUNT_MARGIN_LEVEL); if(ml>0 && ml<300) return "margin level under 300%";
   return "";
  }

//---------------------------------------------------------------- news from MT5's own calendar (USD, or the index's own currency)
struct NewsT { string cur; long t; }; NewsT NW[]; long g_newsAt=0; bool g_newsOk=false;
void LoadNews()
  {
   if(g_test || UtcNow()-g_newsAt<(g_newsOk?6*3600:900)) return; g_newsAt=UtcNow(); string cur[]={"USD","EUR","GBP","JPY"}; NewsT got[]; bool ok=false;
   for(int c=0;c<4;c++)
     {
      MqlCalendarValue v[]; ResetLastError(); int n=CalendarValueHistory(v, (datetime)(Srv()-7200), (datetime)(Srv()+2*86400), NULL, cur[c]); if(n>0) ok=true;
      for(int i=0;i<n;i++) { MqlCalendarEvent e; if(CalendarEventById(v[i].event_id,e) && e.importance==CALENDAR_IMPORTANCE_HIGH) { int q=ArraySize(got); ArrayResize(got,q+1); got[q].cur=cur[c]; got[q].t=SrvToUtc((long)v[i].time); } }
     }
   if(ok) { ArrayResize(NW,ArraySize(got)); for(int i=0;i<ArraySize(got);i++) NW[i]=got[i]; } else if(g_newsOk) Tell("MT5's news calendar does not answer. Trading goes on with the news times it already knows", false);
   g_newsOk=ok;
  }
bool NewsNear(const string mk) { string own=mk=="DAX"?"EUR":mk=="UKX"?"GBP":mk=="NI225"?"JPY":""; long now=UtcNow(); for(int i=0;i<ArraySize(NW);i++) if((NW[i].cur=="USD"||NW[i].cur==own) && MathAbs(NW[i].t-now)<=3600) return true; return false; }

//---------------------------------------------------------------- size: the wanted risk, or the smallest lot while that stays under MaxTradeRisk
double Size(const string sym, const string mk, bool buy, double price, double sl, double pct, string &why)
  {
   double bal=MathMin(AccountInfoDouble(ACCOUNT_BALANCE),AccountInfoDouble(ACCOUNT_EQUITY)), lpl=LossPerLot(sym,buy,price,sl), mn=SymbolInfoDouble(sym,SYMBOL_VOLUME_MIN), dist=MathAbs(price-sl), spr=SymbolInfoDouble(sym,SYMBOL_ASK)-SymbolInfoDouble(sym,SYMBOL_BID);
   if(lpl<=0 || dist<=0) { why="cannot price the stop"; return 0; }
   if(spr>dist*MaxSpreadShare/100) { why=StringFormat("the spread is %.0f%% of the stop",100*spr/dist); return 0; }
   if(dist<=SymbolInfoInteger(sym,SYMBOL_TRADE_STOPS_LEVEL)*SymbolInfoDouble(sym,SYMBOL_POINT)) { why="the stop is closer than the broker allows"; return 0; }
   double lots=MathMin(MathMax(mn,LotsDown(sym,bal*MathMin(pct*RiskScale,MaxTradeRisk)/100/lpl)),SymbolInfoDouble(sym,SYMBOL_VOLUME_MAX)), money=lots*lpl;
   if(money>bal*MaxTradeRisk/100) { why=StringFormat("the smallest lot risks $%.2f, over %.1f%% of the wallet",money,MaxTradeRisk); return 0; }
   if(RiskNow("")+money>bal*MaxOpenRisk/100) { why=StringFormat("more than %.1f%% would be at risk in all trades",MaxOpenRisk); return 0; }
   if(RiskNow(GroupOf(mk))+money>bal*MaxGroupRisk/100) { why=StringFormat("more than %.1f%% would be at risk in this group",MaxGroupRisk); return 0; }
   double mar=0; if(!OrderCalcMargin(buy?ORDER_TYPE_BUY:ORDER_TYPE_SELL,sym,lots,price,mar)) { why="cannot price the margin"; return 0; }
   if(mar>AccountInfoDouble(ACCOUNT_MARGIN_FREE)*0.5) { why="it would use over half of the free margin"; return 0; }
   return lots;
  }
/** Was this signal already traded? Asks the broker, not our memory: no double trade after a crash. */
bool Traded(const string id)
  {
   ulong t; for(int i=PositionsTotal()-1;i>=0;i--) if(MinePos(i,t) && SameId(PositionGetString(POSITION_COMMENT),id)) return true;
   for(int i=OrdersTotal()-1;i>=0;i--) if(MineOrd(i,t) && SameId(OrderGetString(ORDER_COMMENT),id)) return true;
   if(!HistorySelect((datetime)(Srv()-3*86400),(datetime)(Srv()+86400))) return true;                       // no answer: do not trade
   for(int i=HistoryOrdersTotal()-1;i>=0;i--) { t=HistoryOrderGetTicket(i); if(t>0 && HistoryOrderGetInteger(t,ORDER_MAGIC)==Magic && SameId(HistoryOrderGetString(t,ORDER_COMMENT),id) && HistoryOrderGetInteger(t,ORDER_STATE)!=ORDER_STATE_REJECTED) return true; }
   return false;
  }

struct Wait { string rule, mk, sym; long key; bool buy; double slD, tpD, pct; long until, next; }; Wait W[];          // market still closed: tried again for 2 hours
/** One trade. kind 0 = now, 2 = stop order at lev, gone by itself at `until` (UTC) even if this PC is off. */
void Place(const string rule, const string mk, long key, const string sym, bool buy, int kind, double lev, double slD, double tpD, double pct, long until=0)
  {
   int r=Find(rule,mk,key); if(r<0) r=Add(rule,mk,key,sym); string id=IdOf(rule,mk,key), why=Block(); if(why!="") { R[r].why=why; Print("EpicalOne: ",id," skipped: ",why); return; }
   if(R[r].conf<MinConfidence-0.001) { R[r].why=StringFormat("confidence %.1f is under %.1f",R[r].conf,MinConfidence); Print("EpicalOne: ",id," skipped: ",R[r].why); return; }
   if(Traded(id)) { R[r].why="already traded"; return; }
   if(PriceAge(sym)>(kind==0?180:900)) { why="the price is old"; }
   double ask=SymbolInfoDouble(sym,SYMBOL_ASK), bid=SymbolInfoDouble(sym,SYMBOL_BID); bool now=kind==0 || (buy?ask>=lev:bid<=lev); double px=now?(buy?ask:bid):Norm(sym,lev), s=buy?1:-1;
   if(ask<=0 || bid<=0 || ask<bid) why="no price"; if(why=="" && kind==2 && now && s*(px-lev)>0.25*slD) why="the price is already far past the level";
   double sl=Norm(sym,px-s*slD), tp=tpD>0?Norm(sym,px+s*tpD):0, lots=0; if(why=="" || (why=="the price is old" && kind==0)) { string w=""; lots=Size(sym,mk,buy,px,sl,pct,w); if(w!="") why=w; }
   if(why=="the price is old" && kind==0) { Queue(rule,mk,key,sym,buy,slD,tpD,pct); R[r].why="waiting for the market to open"; return; }
   if(why!="" || lots<=0) { R[r].why=why; Print("EpicalOne: ",id," skipped: ",why); return; }
   string tag=id+" "+IntegerToString((int)MathRound(R[r].conf*10)); trade.SetTypeFillingBySymbol(sym); bool ok; datetime ex=0; ENUM_ORDER_TYPE_TIME tt=ORDER_TIME_GTC;
   if(!now && until>0 && (SymbolInfoInteger(sym,SYMBOL_EXPIRATION_MODE)&SYMBOL_EXPIRATION_SPECIFIED)!=0) { tt=ORDER_TIME_SPECIFIED; ex=(datetime)UtcToSrv(until); }
   if(now) ok=buy?trade.Buy(lots,sym,0,sl,tp,tag):trade.Sell(lots,sym,0,sl,tp,tag); else ok=buy?trade.BuyStop(lots,px,sym,sl,tp,tt,ex,tag):trade.SellStop(lots,px,sym,sl,tp,tt,ex,tag);
   uint rc=trade.ResultRetcode();
   if(kind==0 && rc==TRADE_RETCODE_MARKET_CLOSED) { Queue(rule,mk,key,sym,buy,slD,tpD,pct); R[r].why="waiting for the market to open"; return; }
   if(!ok || trade.ResultOrder()==0) { R[r].why="the broker refused it: "+trade.ResultRetcodeDescription(); Tell(id+" refused: "+trade.ResultRetcodeDescription()); return; }      // never sent twice
   R[r].st=now?2:1; R[r].tk=trade.ResultOrder(); R[r].dist=slD; R[r].sl=sl; R[r].why=""; g_nDay++;
   Tell(StringFormat("Confidence %.1f: %s %s %s lots%s, stop %s",R[r].conf,buy?"BUY":"SELL",sym,DoubleToString(lots,2),now?"":" waiting at "+DoubleToString(px,(int)SymbolInfoInteger(sym,SYMBOL_DIGITS)),DoubleToString(sl,(int)SymbolInfoInteger(sym,SYMBOL_DIGITS))),true); Save();
  }
void Queue(const string rule, const string mk, long key, const string sym, bool buy, double slD, double tpD, double pct)
  {
   for(int i=0;i<ArraySize(W);i++) if(W[i].key==key && W[i].rule==rule && W[i].mk==mk) return;
   int q=ArraySize(W); ArrayResize(W,q+1); W[q].rule=rule; W[q].mk=mk; W[q].key=key; W[q].sym=sym; W[q].buy=buy; W[q].slD=slD; W[q].tpD=tpD; W[q].pct=pct; W[q].until=UtcNow()+7200; W[q].next=UtcNow()+60;
  }
void Retry()
  {
   long now=UtcNow();
   for(int i=ArraySize(W)-1;i>=0;i--)
     {
      if(now<W[i].next) continue; Wait w=W[i]; W[i].next=now+60; int r=Find(w.rule,w.mk,w.key); bool drop=r<0 || R[r].st!=0 || now>w.until || NewsNear(w.mk);
      if(!drop) { Place(w.rule,w.mk,w.key,w.sym,w.buy,0,0,w.slD,w.tpD,w.pct); r=Find(w.rule,w.mk,w.key); drop=r<0 || R[r].st!=0 || R[r].why!="waiting for the market to open"; }
      if(drop) ArrayRemove(W,i,1);
     }
  }

//---------------------------------------------------------------- candles and indicators, closed candles only
bool Closed(const string sym, ENUM_TIMEFRAMES tf, int want, int least, MqlRates &r[]) { ArraySetAsSeries(r,false); return CopyRates(sym,tf,1,want,r)>=least; }
void Atr20(const MqlRates &r[], double &a[]) { int n=ArraySize(r); ArrayResize(a,n); double sw=0,sx=0; for(int i=0;i<n;i++) { double pc=i>0?r[i-1].close:r[i].close, tr=MathMax(r[i].high,pc)-MathMin(r[i].low,pc); sx=sx*0.95+tr; sw=sw*0.95+1; a[i]=sx/sw; } }
string g_bk[]; long g_bt[];
/** A new candle, seen in the first 10 minutes of its hour. An older one is not traded late. */
bool NewBar(const string sym, ENUM_TIMEFRAMES tf, long &t0)
  {
   t0=(long)iTime(sym,tf,0); if(t0<=0) return false; string k=sym+"|"+IntegerToString((int)tf); int j=-1; for(int i=0;i<ArraySize(g_bk);i++) if(g_bk[i]==k) { j=i; break; }
   if(j>=0 && g_bt[j]==t0) return false; long h1=(long)iTime(sym,PERIOD_H1,0); bool fresh=Srv()-h1<=600 && (long)iTime(sym,PERIOD_H1,1)<t0;
   if(j<0) { j=ArraySize(g_bk); ArrayResize(g_bk,j+1); ArrayResize(g_bt,j+1); g_bk[j]=k; } g_bt[j]=t0; return fresh;
  }
bool HasOpen(const string rule, const string mk) { for(int i=0;i<ArraySize(R);i++) if((R[i].st==1 || R[i].st==2) && R[i].mk==mk && R[i].rule==rule) return true; return false; }
void Candles()
  {
   long t0; MqlRates r[]; double a[]; string cry[]={"BTC","ETH"}, idx[]={"SPX","DJI","NASDAQ","DAX","UKX","NI225"};
   for(int m=0;m<2 && UseBig;m++)
     {
      string mk=cry[m], sym=Resolve(mk); if(sym=="" || !NewBar(sym,PERIOD_H1,t0)) continue; if(!Closed(sym,PERIOD_H1,2600,500,r)) { Print("EpicalOne: not enough ",sym," history yet"); continue; }
      int n=ArraySize(r), i=n-1; Atr20(r,a); long key=SrvToUtc(t0); double body=r[i].close-r[i].open; if(MathAbs(body)<=2.5*a[i] || Find("big",mk,key)>=0 || HasOpen("big",mk)) continue;
      if(t0-(long)r[i].time>3600) { Add("big",mk,key,sym,"candles are missing before this one"); continue; }
      int from=MathMax(0,n-2000), less=0, same=0; double v=a[i]/r[i].close; for(int q=from;q<n;q++) { double z=a[q]/r[q].close; if(z<v) less++; else if(z==v) same++; }
      double rank=(less+(same+1)/2.0)/(n-from); long wd=(key/86400+4)%7;
      if(NewsNear(mk)) Add("big",mk,key,sym,"big news within an hour"); else if(wd==0 || wd==6) Add("big",mk,key,sym,"weekend"); else if(rank>=0.66) Add("big",mk,key,sym,StringFormat("volatility is in its top third (%.0f%%)",rank*100));
      else Place("big",mk,key,sym,body>0,0,0,2*a[i],0,BigRisk);
     }
   for(int m=0;m<6 && UseDip;m++)
     {
      string mk=idx[m], sym=Resolve(mk); if(sym=="" || !NewBar(sym,PERIOD_D1,t0) || !Closed(sym,PERIOD_D1,500,80,r)) continue;
      int i=ArraySize(r)-1; Atr20(r,a); long key=SrvToUtc(t0); double ll=r[i-1].low; for(int q=i-20;q<i;q++) ll=MathMin(ll,r[q].low);
      if(r[i].close>=ll || Find("dip",mk,key)>=0 || HasOpen("dip",mk)) continue;
      if(NewsNear(mk)) Add("dip",mk,key,sym,"big news within an hour"); else Place("dip",mk,key,sym,true,0,0,2*a[i],2*a[i],DipRisk);
     }
  }

//---------------------------------------------------------------- Nasdaq session rules
struct Sess { long day; int n; double o,h,l,c; };
long g_nqDay=0, g_nqTry=0; double g_hi=0, g_lo=0, g_up=0, g_dn=0; int g_side=0, g_wside=0;
void Nasdaq()
  {
   if(!UseOpen && !UseWill) return; string sym=Resolve("NASDAQ"); if(sym=="") return; long ny=Ny(UtcNow()), day=ny/86400, key=day*86400; int mod=(int)((ny%86400)/60), wd=(int)((day+4)%7);
   if(wd==0 || wd==6 || mod<570 || mod>=960) return; bool needO=UseOpen && mod>=575 && mod<720 && Find("open","NASDAQ",key)<0 && Find("openS","NASDAQ",key)<0, needW=UseWill && mod<955 && Find("will","NASDAQ",key)<0;
   if((!needO && !needW) || UtcNow()<g_nqTry) return; g_nqTry=UtcNow()+(g_test?5:4);
   MqlRates r[]; ArraySetAsSeries(r,false); if(CopyRates(sym,PERIOD_M5,0,9500,r)<3000) { static long said=0; if(said!=day) { said=day; Print("EpicalOne: waiting for ",sym," 5-minute history"); } return; }   // with the running candle
   int n=ArraySize(r), non=0; double onh=0, onl=0, op=0, hi=0, lo=0, sh=0, sl=0; bool broke=false; Sess S[]; int ns=0;
   for(int i=0;i<n;i++)
     {
      long t=Ny(SrvToUtc((long)r[i].time)), dd=t/86400; int mm=(int)((t%86400)/60), dw=(int)((dd+4)%7);
      if(dw>=1 && dw<=5 && mm>=570 && mm<960 && dd<day) { if(ns==0 || S[ns-1].day!=dd) { ArrayResize(S,ns+1,64); S[ns].day=dd; S[ns].n=0; S[ns].o=r[i].open; S[ns].h=r[i].high; S[ns].l=r[i].low; ns++; } S[ns-1].n++; S[ns-1].h=MathMax(S[ns-1].h,r[i].high); S[ns-1].l=MathMin(S[ns-1].l,r[i].low); S[ns-1].c=r[i].close; }
      if((dd==day-1 && mm>=1080) || (dd==day && mm<570)) { if(non==0) { onh=r[i].high; onl=r[i].low; } onh=MathMax(onh,r[i].high); onl=MathMin(onl,r[i].low); non++; }
      if(dd==day && mm==570) { op=r[i].open; hi=r[i].high; lo=r[i].low; sh=hi; sl=lo; } else if(dd==day && mm>570) { sh=MathMax(sh,r[i].high); sl=MathMin(sl,r[i].low); if(hi>0 && (r[i].high>hi || r[i].low<lo)) broke=true; }
     }
   if(op<=0) { if(mod>=580) { if(needO) Add("open","NASDAQ",key,sym,"no 09:30 candle today"); if(needW) Add("will","NASDAQ",key,sym,"no 09:30 candle today"); } return; }
   Sess F[]; int nf=0; for(int i=0;i<ns;i++) if(S[i].n>=60 && S[i].h>S[i].l) { ArrayResize(F,nf+1,64); F[nf++]=S[i]; }         // short holiday sessions do not count
   double spr=SymbolInfoDouble(sym,SYMBOL_ASK)-SymbolInfoDouble(sym,SYMBOL_BID), ts=SymbolInfoDouble(sym,SYMBOL_TRADE_TICK_SIZE);
   if(needW)
     {
      if(nf<14) Add("will","NASDAQ",key,sym,"not enough price history");
      else
        {
         double hh=0, ll=1e18, rg=F[nf-1].h-F[nf-1].l; for(int i=nf-14;i<nf;i++) { hh=MathMax(hh,F[i].h); ll=MathMin(ll,F[i].l); }
         double wr=-100*(hh-F[nf-1].c)/(hh-ll); g_up=op+0.5*rg; g_dn=op-0.5*rg; g_wside=wr>-50?1:-1;
         if(sh>=g_up || sl<=g_dn) Add("will","NASDAQ",key,sym,"the first break had already happened"); else Place("will","NASDAQ",key,sym,g_wside>0,2,g_wside>0?g_up+spr:g_dn,0.5*rg,0.5*rg,WillRisk,SessUtc(day,955));
        }
     }
   if(needO)
     {
      if(nf<20 || non<50 || onh<=onl || hi<=lo) { Add("open","NASDAQ",key,sym,"not enough price history"); return; } if(broke) { Add("open","NASDAQ",key,sym,"the first break had already happened"); return; }
      double sma=0; for(int i=nf-20;i<nf;i++) sma+=F[i].c/20; int tdir=F[nf-1].c>sma?1:-1; double pos=(op-onl)/(onh-onl); int side=pos>=0.6?1:pos<=0.4?-1:0;
      if(side!=0 && side!=tdir) { Add("open","NASDAQ",key,sym,"the overnight side and the 20-day trend disagree"); return; }
      g_nqDay=day; g_hi=hi; g_lo=lo; g_side=side; double w=(hi-lo)*0.75;
      if(side>=0) Place("open","NASDAQ",key,sym,true,2,hi+spr+ts,w,0,OpenRisk,SessUtc(day,720)); if(side<=0) Place(side==0?"openS":"open","NASDAQ",key,sym,false,2,lo-ts,w,0,OpenRisk,SessUtc(day,720));
     }
  }
long SessUtc(long day, int minute) { long local=day*86400+minute*60, utc=local+18000; return local-NyOff(utc); }

//---------------------------------------------------------------- order flow at yesterday's prices (gold, silver, oil). Same rule and numbers as the website:
// trade/flow/zones.js, trade/flow/zonerule.js, trade/signals/score.js. Candles come from Binance's public data and are only numbers to this EA:
// they are checked, they can never raise the risk, and without them there is simply no zones trade.
#define ZHOST "https://fapi.binance.com"
#define ZHOLD 48
#define ZBACK 17
#define ZBARS 1000
string ZM[3]={"GOLD","SILVER","OIL"}, ZS[3]={"XAUUSDT","XAGUSDT","CLUSDT"}; double ZSPR[3]={0.35,0.035,0.05}, ZBT[3]={10.0,8.4,5.7};
double ZW[9]={0.04599,0.01862,0.00159,-0.00375,0.05104,-0.03179,0.01384,-0.00851,-0.04124}, ZC=-0.14045, ZQ[101]={-0.34728,-0.25762,-0.23484,-0.21978,-0.20862,-0.20068,-0.19421,-0.18876,-0.18397,-0.17994,-0.17604,-0.17303,-0.1703,-0.16757,-0.16502,-0.16257,-0.1603,-0.15803,-0.15585,-0.15379,-0.15182,-0.14971,-0.14775,-0.14592,-0.14409,-0.14224,-0.14054,-0.13887,-0.13727,-0.13561,-0.13397,-0.13228,-0.13058,-0.12902,-0.12732,-0.12568,-0.12405,-0.1224,-0.1208,-0.11913,-0.11756,-0.11593,-0.1144,-0.11282,-0.11124,-0.1097,-0.10803,-0.10649,-0.10486,-0.10331,-0.10178,-0.1003,-0.09885,-0.09736,-0.0958,-0.09433,-0.09277,-0.09122,-0.08971,-0.08823,-0.08683,-0.08543,-0.08397,-0.08256,-0.08104,-0.0795,-0.07809,-0.07654,-0.07508,-0.07358,-0.07203,-0.07045,-0.06888,-0.06727,-0.06561,-0.06401,-0.06223,-0.06051,-0.05866,-0.05685,-0.05504,-0.05312,-0.05131,-0.04922,-0.04694,-0.04442,-0.04195,-0.03932,-0.03607,-0.03275,-0.0291,-0.02507,-0.01981,-0.01423,-0.00694,0.00221,0.01566,0.03291,0.04781,0.06513,0.16713};
struct FBar { long t; double o,h,l,c,v,d; };                    // t in UTC seconds, d = bought minus sold
struct FDay { int m; long day; bool empty; double z[5]; };       // high, low, value area high, value area low, most traded price
FDay FD[]; long g_fdone[3]={0,0,0}, g_fnext=0, g_fok[3]={0,0,0}, g_fdown=0; int g_ffail=0; string g_ferr="";
bool ZShut(long t) { int h=(int)((t/3600+72)%168); return h>=118 && h<167; }   // the weekend, Friday 22:00 to Sunday 23:00 UTC
long ZDay(long t) { return (t+7200)/86400; }
string FlowText() { if(g_ferr!="") return "no data ("+g_ferr+"): no zones trades, the rest works"; long a=0; for(int i=0;i<3;i++) a=MathMax(a,g_fok[i]); return a==0?"loading":"ok, last read "+TimeToString((datetime)a,TIME_MINUTES)+" UTC"; }
bool FlowBad(const string why)
  {
   g_ferr=why; g_ffail++; g_fnext=UtcNow()+MathMin(300,15*(long)MathPow(2,MathMin(g_ffail-1,5))); if(g_fdown==0) g_fdown=UtcNow();
   static long said=0; if(UtcNow()-g_fdown>=1800 && said!=g_fdown) { said=g_fdown; Tell("no order-flow data for 30 minutes ("+why+"). No new gold, silver or oil trades; open trades keep their stops and everything else goes on"); } return false;
  }
/** "[[time,"open","high",...12 fields],...]" to candles. Anything odd: nothing is used. */
bool FlowParse(string s, int sec, FBar &b[])
  {
   StringReplace(s,"[",""); StringReplace(s,"]",""); StringReplace(s,"\"",""); string f[]; int n=StringSplit(s,',',f); if(n<12 || n%12!=0) return false; n/=12; ArrayResize(b,n);
   for(int i=0;i<n;i++)
     {
      int q=i*12; b[i].t=StringToInteger(f[q])/1000; b[i].o=StringToDouble(f[q+1]); b[i].h=StringToDouble(f[q+2]); b[i].l=StringToDouble(f[q+3]); b[i].c=StringToDouble(f[q+4]); b[i].v=StringToDouble(f[q+5]); double y=StringToDouble(f[q+9]); b[i].d=2*y-b[i].v;
      if(b[i].t%sec!=0 || (i>0 && b[i].t<=b[i-1].t) || !(b[i].l>0) || b[i].h<MathMax(b[i].o,b[i].c) || b[i].l>MathMin(b[i].o,b[i].c) || b[i].h>b[i].l*1.5 || b[i].v<0 || y<0 || y>b[i].v*1.000001) return false;
     }
   return true;
  }
bool FlowGet(int m, const string iv, int sec, long from, int lim, FBar &b[])
  {
   if(g_test) return FlowFile(m,sec,from,lim,b);
   string url=ZHOST+"/fapi/v1/klines?symbol="+ZS[m]+"&interval="+iv+"&limit="+IntegerToString(lim)+(from>0?"&startTime="+IntegerToString(from*1000)+"&endTime="+IntegerToString((from+86400)*1000-1):""), rh; char d[], r[]; ResetLastError();
   int code=WebRequest("GET",url,"",3000,d,r,rh);
   if(code==-1) return FlowBad(GetLastError()==4014?"allow "+ZHOST+" in Tools > Options > Expert Advisors":"no internet or Binance is down");
   if(code==418 || code==429) { FlowBad("Binance asks to wait"); g_fnext=UtcNow()+600; return false; } if(code!=200) return FlowBad("Binance answered "+IntegerToString(code));
   if(ArraySize(r)>3000000 || !FlowParse(CharArrayToString(r,0,WHOLE_ARRAY,CP_UTF8),sec,b)) return FlowBad("the data looked wrong"); return true;
  }
/** Strategy tester only: one-minute candles from a file, because the tester has no internet. */
struct FRaw { double t,o,h,l,c,v,y; };
FRaw FR0[], FR1[], FR2[];
bool FlowFile(int m, int sec, long from, int lim, FBar &b[])
  {
   if(m==0) return FlowCut(FR0,m,sec,from,lim,b); if(m==1) return FlowCut(FR1,m,sec,from,lim,b); return FlowCut(FR2,m,sec,from,lim,b);
  }
bool FlowCut(FRaw &a[], int m, int sec, long from, int lim, FBar &b[])
  {
   if(TestNoData && (UtcNow()/86400)%3==0) return FlowBad("test: no internet"); int n=ArraySize(a); if(n==0) { int h=FileOpen("flow_"+ZS[m]+".bin",FILE_READ|FILE_BIN|FILE_COMMON|FILE_SHARE_READ); if(h==INVALID_HANDLE) return FlowBad("no test file"); FileReadArray(h,a); FileClose(h); n=ArraySize(a); }
   long now=UtcNow(), t0=from>0?from:(now/sec-lim+1)*sec, t1=from>0?from+lim*sec:now+1; int lo=0, hi=n; while(lo<hi) { int q=(lo+hi)/2; if(a[q].t/1000<t0) lo=q+1; else hi=q; }
   ArrayResize(b,0,lim+1); int k=0; for(int i=lo;i<n && a[i].t/1000<t1;i++) { long t=((long)(a[i].t/1000)/sec)*sec; if(k==0 || b[k-1].t!=t) { ArrayResize(b,k+1,lim+1); b[k].t=t; b[k].o=a[i].o; b[k].h=a[i].h; b[k].l=a[i].l; b[k].v=0; b[k].d=0; k++; } b[k-1].h=MathMax(b[k-1].h,a[i].h); b[k-1].l=MathMin(b[k-1].l,a[i].l); b[k-1].c=a[i].c; b[k-1].v+=a[i].v; b[k-1].d+=2*a[i].y-a[i].v; }
   return k>0?true:FlowBad("test file ended");
  }
int DayAt(int m, long day) { for(int i=ArraySize(FD)-1;i>=0;i--) if(FD[i].m==m && FD[i].day==day) return i; return -1; }
/** The prices of one finished day, from its one-minute candles. */
bool LoadDay(int m, long day)
  {
   long start=day*86400-7200; int open=0; for(long t=start;t<start+86400;t+=3600) if(!ZShut(t)) open+=60; FDay x; x.m=m; x.day=day; x.empty=open==0; ArrayInitialize(x.z,0);
   if(open>0)
     {
      FBar r[]; if(!FlowGet(m,"1m",60,start,1440,r)) return false; double bin=MathLog(1.0005), hi=0, lo=1e18, tot=0; int n=0; for(int i=0;i<ArraySize(r);i++) { if(ZShut(r[i].t) || r[i].t>=start+86400) continue; n++; hi=MathMax(hi,r[i].h); lo=MathMin(lo,r[i].l); tot+=r[i].v; }
      if(n<open*0.98) return FlowBad("candles are missing"); int b0=(int)MathFloor(MathLog(lo)/bin), nb=(int)MathFloor(MathLog(hi)/bin)-b0+1; double P[]; ArrayResize(P,nb); ArrayInitialize(P,0);
      for(int i=0;i<ArraySize(r);i++) { if(ZShut(r[i].t) || r[i].t>=start+86400) continue; int a=(int)MathFloor(MathLog(r[i].l)/bin)-b0, z=(int)MathFloor(MathLog(r[i].h)/bin)-b0; for(int q=a;q<=z;q++) P[q]+=r[i].v/(z-a+1); }
      int poc=0; for(int q=1;q<nb;q++) if(P[q]>P[poc]) poc=q; int a=poc, z=poc; double s=P[poc]; while(s<0.7*tot && (a>0 || z<nb-1)) { double u=z<nb-1?P[z+1]:-1, w=a>0?P[a-1]:-1; if(u>=w) { z++; s+=u; } else { a--; s+=w; } }
      x.z[0]=hi; x.z[1]=lo; x.z[2]=MathExp((b0+z+1)*bin); x.z[3]=MathExp((b0+a)*bin); x.z[4]=MathExp((b0+poc+0.5)*bin);
     }
   int k=ArraySize(FD); for(int i=k-1;i>=0;i--) if(FD[i].m==m && FD[i].day<day-40) { ArrayRemove(FD,i,1); k--; } ArrayResize(FD,k+1,64); FD[k]=x; return true;
  }
//--- the rule on finished candles
FBar X[]; double Xar[], Xad[], Xav[]; int Xq[], Xtr[], Xab[], Xex[], Xup[]; bool Xto[]; int g_xn=0, g_xm=0;
int Sgn(double v) { return v>0?1:v<0?-1:0; }
bool NearZ(int i, double z) { return X[i].l<=z+0.1*Xar[i] && X[i].h>=z-0.1*Xar[i]; }
/** All numbers per candle. n = the finished ones; X[n] is the running candle (only its open is used). */
void Prepare(int m, const FBar &raw[], long upto)
  {
   int all=0, n; ArrayResize(X,ArraySize(raw)); for(int i=0;i<ArraySize(raw);i++) if(!ZShut(raw[i].t)) X[all++]=raw[i]; ArrayResize(X,all); n=all-1; g_xn=n; g_xm=m;
   ArrayResize(Xar,all); ArrayResize(Xad,all); ArrayResize(Xav,all); ArrayResize(Xq,all); ArrayResize(Xtr,all); ArrayResize(Xab,all); ArrayResize(Xex,all); ArrayResize(Xup,all); ArrayResize(Xto,all);
   int L[]; for(int k=0;k<ArraySize(FD);k++) if(FD[k].m==m && !FD[k].empty) { int c=ArraySize(L); ArrayResize(L,c+1); while(c>0 && FD[L[c-1]].day>FD[k].day) { L[c]=L[c-1]; c--; } L[c]=k; }
   int nl=ArraySize(L), g=0;
   for(int i=0;i<all;i++)
     {
      long dd=ZDay(X[i].t); while(g<nl && FD[L[g]].day<dd) g++; Xq[i]=g>0 && dd<=upto+1?L[g-1]:-1; Xtr[i]=0; Xab[i]=Xex[i]=Xup[i]=0; Xto[i]=false; Xar[i]=Xad[i]=Xav[i]=0;
      if(Xq[i]>=0 && g>=5) { double v[5]; int u=0; for(int j=0;j<5;j++) v[j]=(FD[L[g-5+j]].z[2]+FD[L[g-5+j]].z[3])/2; for(int j=1;j<5;j++) if(v[j]>v[j-1]) u++; Xtr[i]=u>=3 && v[4]>v[0]?1:u<=1 && v[4]<v[0]?-1:0; }
      if(i<20) continue; double ar=0, ad=0, av=0; for(int j=i-20;j<i;j++) { ar+=X[j].h-X[j].l; ad+=MathAbs(X[j].d); av+=X[j].v; } Xar[i]=ar/=20; Xad[i]=ad/=20; Xav[i]=av/=20; if(i>=n) continue;
      int sd=Sgn(X[i].d); if(MathAbs(X[i].d)>=1.5*ad && X[i].v>=1.2*av && sd*(X[i].c-X[i].o)<=0.25*ar) Xab[i]=sd;
      double s=0, mh=0, ml=1e18, mv=X[i-1].c-X[i-6].c; for(int j=i-5;j<i;j++) { s+=X[j].d; mh=MathMax(mh,X[j].h); ml=MathMin(ml,X[j].l); }
      Xup[i]=mv>0 && X[i].h>=mh?1:mv<0 && X[i].l<=ml?-1:0; if(Xup[i]>0 && s>=2.5*ad && X[i].d<=0.25*ad) Xex[i]=1; else if(Xup[i]<0 && s<=-2.5*ad && X[i].d>=-0.25*ad) Xex[i]=-1;
      if(Xq[i]>=0) for(int z=0;z<5;z++) if(NearZ(i,FD[Xq[i]].z[z])) { Xto[i]=true; break; }
     }
  }
/** Signal of finished candle i: side and the price behind which the stop goes. */
bool ZSignal(int i, int &side, double &st)
  {
   if(i<26 || i>=g_xn || Xq[i]<0) return false; int q=Xq[i], p=i-1, kd[3]={0,0,0}, kz[3]={0,0,0}; double ks[3]={0,0,0};      // break, trapped, tired
   for(int z=0;z<5;z++)
     {
      double v=FD[q].z[z], rg=X[p].h-X[p].l, body=X[p].c-X[p].o; int d=Sgn(body);
      if(kd[0]==0 && Xq[p]==q && rg>0 && d!=0 && d*(X[p].o-v)<=0 && d*(X[p].c-v)>0 && d*(X[i].c-v)>0 && d*body>=0.5*Xar[p] && (d>0?X[p].c-X[p].l:X[p].h-X[p].c)/rg>=0.67 && d*X[p].d>=1.5*Xad[p]) { kd[0]=d; kz[0]=z; ks[0]=d>0?MathMin(X[p].l,X[i].l):MathMax(X[p].h,X[i].h); }
      for(int j=i-1;j>=i-3;j--) if(Xab[j]!=0 && Xq[j]==q && NearZ(j,v))
        {
         int s=-Xab[j]; bool first=s<0?X[i].c<X[j].l:X[i].c>X[j].h; double w=s<0?X[j].h:X[j].l; for(int k=j+1;k<=i;k++) { if(k<i && (s<0?X[k].c<X[j].l:X[k].c>X[j].h)) first=false; w=s<0?MathMax(w,X[k].h):MathMin(w,X[k].l); }
         if(first) { if(kd[1]==0) { kd[1]=s; kz[1]=z; ks[1]=w; } break; }
        }
      int u=Xup[i]; if(kd[2]==0 && u!=0 && Xex[i]==u && NearZ(i,v) && u*(X[i].c-X[i].o)<0) { kd[2]=-u; kz[2]=z; ks[2]=u>0?X[i].h:X[i].l; }
     }
   int k=kd[0]!=0?0:kd[1]!=0?1:kd[2]!=0?2:-1; if(k<0 || kd[k]==-Xtr[i]) return false; side=kd[k]; st=ks[k]; double c=X[i].c; return c>FD[q].z[2]?side>0:c<FD[q].z[3]?side<0:kz[k]!=4;
  }
/** 60% backtest of this rule on this market, 40% the model on this candle. -1 = no fair reading. */
double ZConf(int i, int d, double st)
  {
   double raw=d*(X[i].c-st)+0.1*Xar[i], ar=Xar[i], ad=Xad[i]; if(!(ar>0) || raw<=0 || raw>4*ar || i<220) return -1; double dist=MathMax(raw,ar), e50=X[0].c, e200=X[0].c, f5=0, f20=0, pv=0, vv=0; long day=-1;
   for(int j=0;j<=i;j++) { e50+=2.0/51*(X[j].c-e50); e200+=2.0/201*(X[j].c-e200); if(j>i-20) f20+=X[j].d; if(j>i-5) f5+=X[j].d; if(ZDay(X[j].t)!=day) { day=ZDay(X[j].t); pv=vv=0; } pv+=(X[j].h+X[j].l+X[j].c)/3*X[j].v; vv+=X[j].v; }
   double vw=vv>0?pv/vv:X[i].c, f[9]; f[0]=d*X[i].d/(ad>0?2*ad:1); f[1]=d*f5/(ad>0?5*ad:1); f[2]=d*f20/(ad>0?10*ad:1); f[3]=Sgn(d*(e50-e200)); f[4]=Sgn(d*(X[i].c-e200)); f[5]=d*(vw-X[i].c)/(2*ar); f[6]=Xav[i]>0?X[i].v/Xav[i]-1:0; f[7]=0; f[8]=MathMin(1,ZSPR[g_xm]/dist/0.16);
   double p=ZC; for(int k=0;k<9;k++) p+=ZW[k]*MathMax(-1,MathMin(1,f[k])); double s=0; if(p>=ZQ[100]) s=10; else if(p>ZQ[0]) { int k=1; while(ZQ[k]<p) k++; double g=ZQ[k]-ZQ[k-1]; s=(k-1+(p-ZQ[k-1])/(g!=0?g:1))/10; }
   return MathFloor((0.6*ZBT[g_xm]+0.4*s)*10+0.5)/10;
  }
/** What the finished candles since the entry did to this trade: 0 = goes on with stop `off` (distance from the entry, minus = loss side), 1 = leave. */
int Replay(long key, int d, double &off, string &why)
  {
   int n=-1; for(int i=g_xn;i>=0;i--) if(X[i].t==key) { n=i; break; } int side; double st; if(n<1 || !ZSignal(n-1,side,st) || side!=d) return -1;
   double e=X[n].o, stop=e-d*MathMax(d*(e-st)+0.1*Xar[n-1],Xar[n-1]), front=0, back=0; bool on=false;
   for(int j=n;j<g_xn;j++)
     {
      if(d>0?X[j].l<=stop:X[j].h>=stop) { why="closed: its stop was hit in the order-flow prices"; return 1; } if(X[j].t+3600>=key+ZHOLD*3600) { why="closed: 48 hours"; return 1; }
      if((Xab[j]==d || Xex[j]==d) && Xto[j]) { why="closed: the push ran out at a zone"; return 1; }
      if(on && d*(X[j].c-front)>0) { double s=back-d*0.1*Xar[j]; if(d*(s-stop)>0 && d*(X[j].c-s)>0) stop=s; on=false; } if(Xab[j]==-d) { on=true; front=d>0?X[j].h:X[j].l; back=d>0?X[j].l:X[j].h; }
     }
   off=d*(stop-e); return 0;
  }
struct ZMove { ulong id; double off; }; ZMove ZV[];      // stops to bring closer; kept until the broker has taken them
void Flow()
  {
   if(!UseZone) return; long now=UtcNow(), hr=now/3600*3600; MoveStops(); if(now<g_fnext) return;
   for(int m=0;m<3;m++)
     {
      if(g_fdone[m]==hr || ZShut(hr)) continue; string mk=ZM[m], sym=Resolve(mk); bool open=HasOpen("zone",mk); if(sym=="" || (0.6*ZBT[m]+4<MinConfidence && !open)) { g_fdone[m]=hr; continue; }   // this market cannot reach the line: nothing to ask for
      long day=ZDay(now); for(long q=day-ZBACK;q<day;q++) if(DayAt(m,q)<0) { if(!LoadDay(m,q)) return; if(!g_test) return; }                             // one question per round, so stops are never kept waiting
      FBar b[]; if(!FlowGet(m,"1h",3600,0,ZBARS,b)) return; int nb=ArraySize(b); if(nb<300 || b[nb-1].t<hr || b[nb-2].t!=hr-3600) { if(now-hr>300) FlowBad("the newest candle is missing"); else g_fnext=now+5; if(now-hr<=3600) return; }
      if(g_ffail>0 && g_fdown>0 && now-g_fdown>=1800) Tell("order-flow data is back"); g_ferr=""; g_ffail=0; g_fdown=0; g_fok[m]=now; g_fdone[m]=hr; Prepare(m,b,day-1); bool left=false;
      for(int r=0;r<ArraySize(R);r++) if(R[r].rule=="zone" && R[r].mk==mk && R[r].st==2)
        {
         ulong pt; if(!PosOf(R[r].tk,pt) || !PositionSelectByTicket(pt)) continue; double off=0; string why=""; int a=Replay(R[r].key,PositionGetInteger(POSITION_TYPE)==POSITION_TYPE_BUY?1:-1,off,why);
         if(a==1) { R[r].why=why; left=true; } else if(a==0) { int q=0; while(q<ArraySize(ZV) && ZV[q].id!=R[r].tk) q++; if(q==ArraySize(ZV)) ArrayResize(ZV,q+1); ZV[q].id=R[r].tk; ZV[q].off=off; }
        }
      if(left && now-hr<=480) { g_fdone[m]=0; g_fnext=now+10; return; }      // leave first, then look again: a new signal may come on the same candle
      int side; double st; if(!ZSignal(g_xn-1,side,st) || open || Find("zone",mk,hr)>=0) continue; double e=X[g_xn].o, dist=MathMax(side*(e-st)+0.1*Xar[g_xn-1],Xar[g_xn-1]), cf=ZConf(g_xn-1,side,st), px=SymbolInfoDouble(sym,SYMBOL_BID);
      int r=Add("zone",mk,hr,sym); R[r].conf=cf; if(now-hr>600) R[r].why="the order-flow data came too late"; else if(cf<0) R[r].why="confidence not known"; else if(MathAbs(px/e-1)>0.03) R[r].why="Binance and the broker disagree on the price"; else if(MathAbs(b[nb-1].c-e)>0.25*dist) R[r].why="the price has already moved";
      if(R[r].why!="") { Print("EpicalOne: ",IdOf("zone",mk,hr)," skipped: ",R[r].why); continue; } Place("zone",mk,hr,sym,side>0,0,0,dist,0,ZoneRisk);
     }
  }
void MoveStops()
  {
   for(int q=ArraySize(ZV)-1;q>=0;q--)
     {
      ulong pt; int r=-1; for(int i=0;i<ArraySize(R);i++) if(R[i].tk==ZV[q].id && R[i].st==2) r=i; if(r<0 || !PosOf(ZV[q].id,pt) || !PositionSelectByTicket(pt)) { ArrayRemove(ZV,q,1); continue; }
      string sym=PositionGetString(POSITION_SYMBOL); int d=PositionGetInteger(POSITION_TYPE)==POSITION_TYPE_BUY?1:-1; double o=PositionGetDouble(POSITION_PRICE_OPEN), sl=PositionGetDouble(POSITION_SL), want=Norm(sym,o+d*ZV[q].off), px=d>0?SymbolInfoDouble(sym,SYMBOL_BID):SymbolInfoDouble(sym,SYMBOL_ASK);
      if(sl<=0) continue; if(d*(want-sl)<=SymbolInfoDouble(sym,SYMBOL_POINT)) { ArrayRemove(ZV,q,1); continue; }                                          // only ever closer
      if(d*(px-want)<=SymbolInfoInteger(sym,SYMBOL_TRADE_STOPS_LEVEL)*SymbolInfoDouble(sym,SYMBOL_POINT)) { R[r].why="closed: the price is already behind the new stop"; ArrayRemove(ZV,q,1); continue; }
      if(Try(r) && trade.PositionModify(pt,want,PositionGetDouble(POSITION_TP))) { R[r].sl=want; if(!g_test) Tell(StringFormat("%s stop moved to %s",sym,DoubleToString(want,(int)SymbolInfoInteger(sym,SYMBOL_DIGITS))),false); ArrayRemove(ZV,q,1); }
     }
  }

//---------------------------------------------------------------- open trades
bool Try(int r) { long n=UtcNow(); if(n<R[r].next) return false; R[r].next=n+20; return true; }        // a refused close or change is tried again every 20 seconds
void Done(int r, const string why) { R[r].st=3; R[r].why=why; R[r].at=UtcNow(); Print("EpicalOne: ",IdOf(R[r].rule,R[r].mk,R[r].key)," ",why); }
void CancelOrders(const string why) { ulong t; for(int i=OrdersTotal()-1;i>=0;i--) if(MineOrd(i,t)) { if(trade.OrderDelete(t)) Print("EpicalOne: order ",t," cancelled: ",why); } ArrayResize(W,0); }
/** Memory is only a help: whatever the broker says we hold is what we manage. */
void Rebuild()
  {
   ulong t; string rule, mk; long key;
   for(int i=PositionsTotal()-1;i>=0;i--)
     {
      if(!MinePos(i,t)) continue; ulong id=(ulong)PositionGetInteger(POSITION_IDENTIFIER); bool have=false; for(int q=0;q<ArraySize(R);q++) if(R[q].tk==id && (R[q].st==1 || R[q].st==2)) { have=true; break; } if(have) continue;
      string sym=PositionGetString(POSITION_SYMBOL); double o=PositionGetDouble(POSITION_PRICE_OPEN), s=PositionGetDouble(POSITION_SL), first=0; if(!ParseId(PositionGetString(POSITION_COMMENT),rule,mk,key)) { rule="lost"; mk=MkOfSym(sym); key=SrvToUtc((long)PositionGetInteger(POSITION_TIME)); }
      if(HistorySelectByPosition((long)id)) for(int q=0;q<HistoryOrdersTotal() && first<=0;q++) { ulong h=HistoryOrderGetTicket(q); if(h==id) first=HistoryOrderGetDouble(h,ORDER_SL); }
      int r=Find(rule,mk,key); if(r<0) r=Add(rule,mk,key,sym); if(ConfIn(PositionGetString(POSITION_COMMENT))>=0) R[r].conf=ConfIn(PositionGetString(POSITION_COMMENT)); R[r].sym=sym; R[r].st=2; R[r].tk=id; R[r].sl=s>0?s:first; R[r].dist=first>0?MathAbs(o-first):s>0?MathAbs(o-s):0; Print("EpicalOne: took over ",sym," trade ",id," (",rule,")");
     }
   for(int i=OrdersTotal()-1;i>=0;i--)
     {
      if(!MineOrd(i,t)) continue; bool have=false; for(int q=0;q<ArraySize(R);q++) if(R[q].tk==t && R[q].st==1) { have=true; break; } if(have) continue;
      if(!ParseId(OrderGetString(ORDER_COMMENT),rule,mk,key)) { trade.OrderDelete(t); continue; }
      double p=OrderGetDouble(ORDER_PRICE_OPEN), s=OrderGetDouble(ORDER_SL); string sym=OrderGetString(ORDER_SYMBOL); int r=Find(rule,mk,key); if(r<0) r=Add(rule,mk,key,sym); R[r].st=1; R[r].tk=t; R[r].sl=s; R[r].dist=MathAbs(p-s);
     }
  }
/** No trade may stay without a stop: put it back, and close the trade when that fails for a minute. */
void Guard()
  {
   ulong t; static ulong bad[]; static long since[];
   for(int i=PositionsTotal()-1;i>=0;i--)
     {
      if(!MinePos(i,t)) continue; double sl=PositionGetDouble(POSITION_SL); int b=-1; for(int q=0;q<ArraySize(bad);q++) if(bad[q]==t) { b=q; break; } if(sl>0) { if(b>=0) { ArrayRemove(bad,b,1); ArrayRemove(since,b,1); } continue; }
      if(b<0) { b=ArraySize(bad); ArrayResize(bad,b+1); ArrayResize(since,b+1); bad[b]=t; since[b]=UtcNow(); Tell("a trade had no stop loss: putting it back"); }
      string sym=PositionGetString(POSITION_SYMBOL); bool buy=PositionGetInteger(POSITION_TYPE)==POSITION_TYPE_BUY; double o=PositionGetDouble(POSITION_PRICE_OPEN), want=0, tp=PositionGetDouble(POSITION_TP), px=buy?SymbolInfoDouble(sym,SYMBOL_BID):SymbolInfoDouble(sym,SYMBOL_ASK);
      ulong id=(ulong)PositionGetInteger(POSITION_IDENTIFIER); for(int q=0;q<ArraySize(R);q++) if(R[q].tk==id && R[q].sl>0) want=R[q].sl;
      if(want<=0) want=Norm(sym,buy?o*0.99:o*1.01); bool past=buy?px<=want:px>=want;
      if(past || UtcNow()-since[b]>60) { if(trade.PositionClose(t)) Tell(sym+" closed: its stop could not be put back"); } else trade.PositionModify(t,want,tp);
     }
  }
void Manage()
  {
   long ny=Ny(UtcNow()); int mod=(int)((ny%86400)/60);
   for(int r=0;r<ArraySize(R);r++)
     {
      if(R[r].st!=1 && R[r].st!=2) continue; string rule=R[r].rule, sym=R[r].sym; bool sess=rule=="open" || rule=="openS" || rule=="will"; ulong pt=0;
      if(R[r].st==1)
        {
         if(PosOf(R[r].tk,pt))
           {
            R[r].st=2; PositionSelectByTicket(pt); bool buy=PositionGetInteger(POSITION_TYPE)==POSITION_TYPE_BUY; double o=PositionGetDouble(POSITION_PRICE_OPEN), risk=LossPerLot(sym,buy,o,PositionGetDouble(POSITION_SL))*PositionGetDouble(POSITION_VOLUME), bal=AccountInfoDouble(ACCOUNT_BALANCE); R[r].sl=PositionGetDouble(POSITION_SL); Tell(sym+" order filled at "+DoubleToString(o,(int)SymbolInfoInteger(sym,SYMBOL_DIGITS)));
            if(risk>bal*MaxTradeRisk*1.35/100) { if(trade.PositionClose(pt)) { Tell(sym+" closed: filled so badly that the risk was too big"); Done(r,"bad fill"); continue; } }
            if(rule=="open" || rule=="openS") for(int q=0;q<ArraySize(R);q++) if(q!=r && R[q].st==1 && R[q].key==R[r].key && (R[q].rule=="open" || R[q].rule=="openS")) { ulong p2=0; if(PosOf(R[q].tk,p2)) { if(trade.PositionClose(p2)) Done(q,"closed: the other side filled first"); } else if(trade.OrderDelete(R[q].tk)) Done(q,"cancelled: the other side filled"); }
           }
         else if(!OrderSelect(R[r].tk)) { if(g_test || TerminalInfoInteger(TERMINAL_CONNECTED)) Done(r,"order gone (expired, filled and closed, or removed by hand)"); continue; }
         else
           {
            string why=""; int stop=rule=="will"?955:720; double b=SymbolInfoDouble(sym,SYMBOL_BID), m1=MathMax(b,iHigh(sym,PERIOD_M1,0)), m2=MathMin(b,iLow(sym,PERIOD_M1,0));
            if(ny/86400!=R[r].key/86400 || mod>=stop) why="cancelled: no break in time";
            else if(rule=="will" && g_up>0 && b>0 && m2>0 && (g_wside>0?m2<=g_dn:m1>=g_up)) why="cancelled: the first break went the other way";
            else if(rule!="will" && g_nqDay==ny/86400 && g_side!=0 && b>0 && m2>0 && (g_side>0?m2<g_lo:m1>g_hi)) why="cancelled: the first break went the other way";
            if(why!="" && Try(r) && trade.OrderDelete(R[r].tk)) Done(r,why); continue;
           }
        }
      if(!PosOf(R[r].tk,pt)) { if(g_test || TerminalInfoInteger(TERMINAL_CONNECTED)) { Done(r,"closed (stop, target or by hand)"); if(!g_test) Tell(sym+" trade closed by its stop, its target or by hand"); } continue; }
      if(!PositionSelectByTicket(pt)) continue; datetime ot=(datetime)PositionGetInteger(POSITION_TIME); bool buy=PositionGetInteger(POSITION_TYPE)==POSITION_TYPE_BUY; string why="";
      if(sess) { if(ny/86400!=R[r].key/86400 || mod>=960) why="closed at 16:00 New York"; } else if(rule=="big") { if(iBarShift(sym,PERIOD_H1,ot,false)>=20) why="closed: 20 hours"; } else if(rule=="zone") { if(UtcNow()>=R[r].key+ZHOLD*3600) why="closed: 48 hours"; else if(R[r].why!="" ) why=R[r].why; } else if(rule=="dip") { if(iBarShift(sym,PERIOD_D1,ot,false)>=20) why="closed: 20 days"; }
      if(why!="") { if(Try(r) && trade.PositionClose(pt)) { Done(r,why); if(!g_test) Tell(sym+" "+why); } continue; }
      double sl=PositionGetDouble(POSITION_SL); if(sl>0 && sl!=R[r].sl) R[r].sl=sl;
      if(rule=="open" || rule=="openS")      // break-even at +1R
        { double o=PositionGetDouble(POSITION_PRICE_OPEN), px=buy?SymbolInfoDouble(sym,SYMBOL_BID):SymbolInfoDouble(sym,SYMBOL_ASK), s=buy?1:-1; if(R[r].dist>0 && sl>0 && s*(sl-o)<-SymbolInfoDouble(sym,SYMBOL_POINT) && s*(px-o)>=R[r].dist && Try(r)) trade.PositionModify(pt,Norm(sym,o),PositionGetDouble(POSITION_TP)); }
     }
  }
void CloseAll()
  {
   if(!g_flat) return; static long next=0; if(UtcNow()<next) return; next=UtcNow()+5; ulong t; CancelOrders("closing everything"); int left=0;
   for(int i=PositionsTotal()-1;i>=0;i--) if(MinePos(i,t)) { string s=PositionGetString(POSITION_SYMBOL); trade.SetTypeFillingBySymbol(s); if(!trade.PositionClose(t)) next=UtcNow()+60; }
   for(int i=PositionsTotal()-1;i>=0;i--) if(MinePos(i,t)) left++; for(int i=OrdersTotal()-1;i>=0;i--) if(MineOrd(i,t)) left++;
   if(left==0) { g_flat=false; Tell("everything is closed ("+g_flatWhy+")"); Save(); }
  }

//---------------------------------------------------------------- the optional one-way report: account, trades, last 200 closed trades
string Clean(string s) { StringReplace(s,"|","/"); StringReplace(s,"\\","/"); StringReplace(s,"\"","'"); StringReplace(s,"\r"," "); StringReplace(s,"\n"," "); return s; }
string Px(const string s, double v) { return DoubleToString(v,(int)SymbolInfoInteger(s,SYMBOL_DIGITS)); }
string SiteId(const string c) { string rule,mk; long key; return ParseId(c,rule,mk,key)?"eo-"+mk+"-"+rule+"-"+IntegerToString(key)+(ConfIn(c)>=0?"-"+IntegerToString((int)MathRound(ConfIn(c)*10)):""):""; }
/** today %, week %, from the best %, at risk %, the limits and the rules that are on. */
string LimitsLine()
  {
   double eq=AccountInfoDouble(ACCOUNT_EQUITY), bal=MathMax(1,AccountInfoDouble(ACCOUNT_BALANCE));
   return StringFormat("%.2f|%.2f|%.2f|%.2f|%g/%g/%g/%g/%g|%s%s%s%s|%s",g_dayRef>0?100*(eq/g_dayRef-1):0,g_weekRef>0?100*(eq/g_weekRef-1):0,g_peak>0?100*(eq/g_peak-1):0,100*RiskNow("")/bal,DayStop,DayClose,WeekStop,MaxFall,MaxOpenRisk,
          UseBig?StringFormat("big:%g ",BigRisk*RiskScale):"",UseDip?StringFormat("dip:%g ",DipRisk*RiskScale):"",UseOpen?StringFormat("open:%g ",OpenRisk*RiskScale):"",(UseWill?StringFormat("will:%g ",WillRisk*RiskScale):"")+(UseZone?StringFormat("zone:%g",ZoneRisk*RiskScale):""),AccountInfoInteger(ACCOUNT_TRADE_MODE)==ACCOUNT_TRADE_MODE_REAL?"real":"demo");
  }
string Skips() { string o=""; int c=0; for(int i=ArraySize(R)-1;i>=0 && c<40;i--) if(R[i].st==0 && R[i].why!="") { o+="SKIP|eo-"+R[i].mk+"-"+R[i].rule+"-"+IntegerToString(R[i].key)+"|"+StringSubstr(Clean(R[i].why),0,110)+"|"+IntegerToString(R[i].at)+"\n"; c++; } return o; }
/** The report text. key changes only when something happened, not with every price tick. */
string BuildReport(string &key)
  {
   string st=""; key=""; ulong t; int sent=0;
   for(int i=0;i<PositionsTotal();i++) if(MinePos(i,t)) { string s=PositionGetString(POSITION_SYMBOL), h="POS|"+IntegerToString(PositionGetInteger(POSITION_IDENTIFIER))+"|"+SiteId(PositionGetString(POSITION_COMMENT))+"|"+s+"|"+(PositionGetInteger(POSITION_TYPE)==POSITION_TYPE_BUY?"BUY":"SELL")+"|"+DoubleToString(PositionGetDouble(POSITION_VOLUME),2)+"|"+Px(s,PositionGetDouble(POSITION_PRICE_OPEN))+"|"+Px(s,PositionGetDouble(POSITION_SL))+"|"; key+=h; st+=h+DoubleToString(PositionGetDouble(POSITION_PROFIT)+PositionGetDouble(POSITION_SWAP),2)+"|"+IntegerToString(SrvToUtc((long)PositionGetInteger(POSITION_TIME)))+"\n"; }
   for(int i=0;i<OrdersTotal();i++) if(MineOrd(i,t)) { string s=OrderGetString(ORDER_SYMBOL), h="ORD|"+IntegerToString((long)t)+"|"+SiteId(OrderGetString(ORDER_COMMENT))+"|"+s+"|"+(IsBuyOrd(OrderGetInteger(ORDER_TYPE))?"BUY":"SELL")+"|"+DoubleToString(OrderGetDouble(ORDER_VOLUME_CURRENT),2)+"|"+Px(s,OrderGetDouble(ORDER_PRICE_OPEN))+"|"+Px(s,OrderGetDouble(ORDER_SL))+"|"+IntegerToString(SrvToUtc((long)OrderGetInteger(ORDER_TIME_SETUP)))+"\n"; key+=h; st+=h; }
   if(HistorySelect((datetime)(Srv()-120*86400),(datetime)(Srv()+86400)))
     {
      int nd=HistoryDealsTotal(), ni=0; ulong ins[]; double ip[], fee[]; string cm[];
      for(int i=0;i<nd;i++) { ulong d=HistoryDealGetTicket(i); if(d==0 || HistoryDealGetInteger(d,DEAL_ENTRY)!=DEAL_ENTRY_IN || HistoryDealGetInteger(d,DEAL_MAGIC)!=Magic) continue; ArrayResize(ins,ni+1,256); ArrayResize(ip,ni+1,256); ArrayResize(fee,ni+1,256); ArrayResize(cm,ni+1,256); ins[ni]=(ulong)HistoryDealGetInteger(d,DEAL_POSITION_ID); ip[ni]=HistoryDealGetDouble(d,DEAL_PRICE); fee[ni]=HistoryDealGetDouble(d,DEAL_COMMISSION); cm[ni]=HistoryDealGetString(d,DEAL_COMMENT); ni++; }
      for(int i=nd-1;i>=0 && sent<200;i--)
        {
         ulong d=HistoryDealGetTicket(i); if(d==0 || HistoryDealGetInteger(d,DEAL_ENTRY)==DEAL_ENTRY_IN) continue; ulong pid=(ulong)HistoryDealGetInteger(d,DEAL_POSITION_ID); int k=-1; for(int j=0;j<ni;j++) if(ins[j]==pid) { k=j; break; } if(k<0) continue; string s=HistoryDealGetString(d,DEAL_SYMBOL); long w=HistoryDealGetInteger(d,DEAL_REASON);
         double pl=HistoryDealGetDouble(d,DEAL_PROFIT)+HistoryDealGetDouble(d,DEAL_SWAP)+HistoryDealGetDouble(d,DEAL_COMMISSION)+HistoryDealGetDouble(d,DEAL_FEE)+fee[k]; fee[k]=0; sent++;
         string h="DEAL|"+IntegerToString((long)d)+"|"+IntegerToString((long)pid)+"|"+SiteId(cm[k])+"|"+s+"|"+(HistoryDealGetInteger(d,DEAL_TYPE)==DEAL_TYPE_SELL?"BUY":"SELL")+"|"+DoubleToString(HistoryDealGetDouble(d,DEAL_VOLUME),2)+"|"+Px(s,ip[k])+"|"+Px(s,HistoryDealGetDouble(d,DEAL_PRICE))+"|"+DoubleToString(pl,2)+"|"+IntegerToString(SrvToUtc((long)HistoryDealGetInteger(d,DEAL_TIME)))+"|"+(w==DEAL_REASON_SL?"sl":w==DEAL_REASON_TP?"tp":w==DEAL_REASON_SO?"stopout":w==DEAL_REASON_EXPERT?"ea":"manual")+"\n"; key+=IntegerToString((long)d); st+=h;
        }
     }
   string acc="ACC|"+VER+"|"+IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN))+"|"+Clean(AccountInfoString(ACCOUNT_SERVER))+"|"+AccountInfoString(ACCOUNT_CURRENCY)+"|"+DoubleToString(AccountInfoDouble(ACCOUNT_BALANCE),2)+"|"+DoubleToString(AccountInfoDouble(ACCOUNT_EQUITY),2)+"|"+DoubleToString(AccountInfoDouble(ACCOUNT_MARGIN_FREE),2)+"|"+IntegerToString(AccountInfoInteger(ACCOUNT_LEVERAGE))+"|"+Clean(Block()==""?"running":Block())+"|"+LimitsLine()+"\n", rep=acc+st+Skips(); return rep;
  }
void Report()
  {
   if(g_test || ReportUrl=="" || StringLen(ReportToken)<8) return; static long next=0, sentAt=0; static int fails=0; static string last=""; long now=UtcNow(); if(now<next) return; next=now+60;
   string key, rep=BuildReport(key); if(key==last && now-sentAt<900) return; StringReplace(rep,"\n","\\n");      // when something happened, else every 15 minutes
   char data[], res[]; string rh; int nb=StringToCharArray("{\"bot\":\"one\",\"rep\":\""+rep+"\"}",data,0,WHOLE_ARRAY,CP_UTF8); if(nb>0) ArrayResize(data,nb-1);
   int code=WebRequest("POST",ReportUrl,"Content-Type: application/json\r\nAuthorization: Bearer "+ReportToken+"\r\n",4000,data,res,rh);   // the answer is never read
   if(code==200) { fails=0; last=key; sentAt=now; } else { fails++; next=now+MathMin(3600,60*(long)MathPow(2,MathMin(fails,6))); if(fails==1) Print("EpicalOne: the website did not take the report (",code,"). Trading is not affected"); }
  }

//---------------------------------------------------------------- chart panel
void Btn(const string n, const string text, int x, color bg) { if(ObjectFind(0,n)<0) { ObjectCreate(0,n,OBJ_BUTTON,0,0,0); ObjectSetInteger(0,n,OBJPROP_CORNER,CORNER_LEFT_LOWER); ObjectSetInteger(0,n,OBJPROP_XDISTANCE,x); ObjectSetInteger(0,n,OBJPROP_YDISTANCE,48); ObjectSetInteger(0,n,OBJPROP_XSIZE,168); ObjectSetInteger(0,n,OBJPROP_YSIZE,32); ObjectSetInteger(0,n,OBJPROP_COLOR,clrWhite); ObjectSetInteger(0,n,OBJPROP_SELECTABLE,false); } ObjectSetInteger(0,n,OBJPROP_BGCOLOR,bg); ObjectSetString(0,n,OBJPROP_TEXT,text); }
long g_armed=0;
void Show(const string extra="")
  {
   if(g_test) return; int p=0,o=0; for(int i=0;i<ArraySize(R);i++) { if(R[i].st==2) p++; if(R[i].st==1) o++; } string b=extra!=""?extra:Block(); double eq=AccountInfoDouble(ACCOUNT_EQUITY), bal=MathMax(1,AccountInfoDouble(ACCOUNT_BALANCE)); long next=0; for(int i=0;i<ArraySize(NW);i++) if(NW[i].t>UtcNow() && (next==0 || NW[i].t<next)) next=NW[i].t;
   string skip=""; int c=0; for(int i=ArraySize(R)-1;i>=0 && c<3;i--) if(R[i].st==0 && R[i].why!="") { skip+="\n   "+R[i].mk+" "+R[i].rule+": "+R[i].why; c++; }
   Comment("EpicalOne ",VER,"   ",AccountInfoInteger(ACCOUNT_TRADE_MODE)==ACCOUNT_TRADE_MODE_REAL?"REAL MONEY":"demo","\n","State: ",b==""?"running":"no new trades, "+b,"\n",StringFormat("Wallet $%.2f   Today %+.2f%% (limit -%.1f%%)   Week %+.2f%% (limit -%.1f%%)\n",eq,g_dayRef>0?100*(eq/g_dayRef-1):0,DayStop,g_weekRef>0?100*(eq/g_weekRef-1):0,WeekStop),StringFormat("From the best $%.2f: %.2f%% (off at -%.0f%%)\n",g_peak,g_peak>0?100*(eq/g_peak-1):0,MaxFall),
           StringFormat("Trades %d   Orders %d   At risk %.2f%% (limit %.1f%%)\n",p,o,100*RiskNow("")/bal,MaxOpenRisk),UseZone?"Order flow: "+FlowText()+"\n":"","Next big news: ",next>0?TimeToString((datetime)next)+" UTC":g_newsOk?"none in 2 days":"calendar not available",g_missing==""?"":"\nNot found here: "+g_missing,skip==""?"":"\nLast skipped:"+skip);
   Btn("EO_pause",g_halt?"Restart after stop":g_pause?"Resume":"Pause new trades",12,g_halt||g_pause?C'14,110,70':C'70,76,88'); Btn("EO_close",g_armed>0?"Press again to close":"CLOSE ALL",188,C'170,40,55'); ChartRedraw();
  }
void OnChartEvent(const int id, const long &l, const double &d, const string &s)
  {
   if(id!=CHARTEVENT_OBJECT_CLICK) return; ObjectSetInteger(0,s,OBJPROP_STATE,false);
   if(s=="EO_pause") { if(g_halt) { g_halt=false; g_peak=MathMin(AccountInfoDouble(ACCOUNT_EQUITY),AccountInfoDouble(ACCOUNT_BALANCE)); Tell("restarted by hand"); } else { g_pause=!g_pause; if(g_pause) CancelOrders("paused by hand"); Tell(g_pause?"paused by hand: open trades keep their stops and exits":"running again"); } Save(); }
   if(s=="EO_close") { if((long)TimeLocal()-g_armed<=6) { g_armed=0; g_pause=true; Flat("by hand"); } else g_armed=(long)TimeLocal(); }
   Show();
  }

//---------------------------------------------------------------- start, timer
bool Owner()
  {
   string gv=Var("owner"), gt=gv+"_t"; double me=(double)(ChartID()%1000000007), t=(double)TimeLocal(); if(GlobalVariableCheck(gv) && GlobalVariableGet(gv)!=me && t-GlobalVariableGet(gt)<30) return false;
   GlobalVariableSet(gv,me); GlobalVariableSet(gt,t); return true;
  }
bool Bad(const string s) { Alert("EpicalOne will not run: ",s); Print("EpicalOne will not run: ",s); return true; }
long g_acc=0;
bool Allowed() { return g_test || AccountInfoInteger(ACCOUNT_TRADE_MODE)==ACCOUNT_TRADE_MODE_DEMO || LiveAccount==AccountInfoInteger(ACCOUNT_LOGIN); }
/** Everything that needs a known account. MT5 can start the EA before it is connected; then this runs later, from the timer. */
bool Setup()
  {
   if(!Allowed() && Bad("this is a real-money account. To allow it, type its number in LiveAccount.")) return false;
   if(AccountInfoInteger(ACCOUNT_MARGIN_MODE)!=ACCOUNT_MARGIN_MODE_RETAIL_HEDGING && Bad("it needs a hedging account.")) return false;
   g_acc=AccountInfoInteger(ACCOUNT_LOGIN); Clocks(); if(!g_test) LoadState(); g_missing=""; ArrayResize(g_mapK,0); ArrayResize(g_mapV,0);
   string mks[]={"BTC","ETH","SPX","DJI","NASDAQ","DAX","UKX","NI225"}; for(int i=0;i<ArraySize(mks);i++) Resolve(mks[i]); for(int i=0;i<3 && UseZone;i++) Resolve(ZM[i]);
   Rebuild(); g_loaded=true; Print("EpicalOne ",VER," started on account ",g_acc,AccountInfoInteger(ACCOUNT_TRADE_MODE)==ACCOUNT_TRADE_MODE_REAL?" (REAL MONEY)":""); return true;
  }
bool Known() { return g_test || (AccountInfoInteger(ACCOUNT_LOGIN)!=0 && AccountInfoString(ACCOUNT_CURRENCY)!="" && SymbolsTotal(false)>0); }
int OnInit()
  {
   g_test=(bool)MQLInfoInteger(MQL_TESTER); g_funds=!g_test;
   if((RiskScale<=0 || RiskScale>1.5 || MaxTradeRisk<=0 || MaxTradeRisk>2 || MaxOpenRisk<=0 || MaxOpenRisk>6 || MaxGroupRisk<=0 || MaxGroupRisk>MaxOpenRisk || DayStop<=0 || DayStop>5 || DayClose<DayStop || DayClose>8 || WeekStop<=0 || WeekStop>10 || MaxFall<=0 || MaxFall>25 || MaxTradesDay<1 || MaxTradesDay>20 || MathMax(MathMax(BigRisk,DipRisk),MathMax(OpenRisk,MathMax(WillRisk,ZoneRisk)))>MaxTradeRisk || MathMin(MathMin(BigRisk,DipRisk),MathMin(OpenRisk,MathMin(WillRisk,ZoneRisk)))<=0 || MinConfidence<0 || MinConfidence>10) && Bad("a risk or confidence setting is outside the safe range.")) return INIT_PARAMETERS_INCORRECT;
   trade.SetExpertMagicNumber(Magic); trade.SetDeviationInPoints(100); trade.LogLevel(LOG_LEVEL_ERRORS);
   if(Known() && !Setup()) return INIT_FAILED; EventSetTimer(g_test?5:2); return INIT_SUCCEEDED;
  }
void OnDeinit(const int reason) { EventKillTimer(); if(g_test || !g_loaded) return; Save(); ObjectDelete(0,"EO_pause"); ObjectDelete(0,"EO_close"); Comment(""); if(GlobalVariableCheck(Var("owner")) && GlobalVariableGet(Var("owner"))==(double)(ChartID()%1000000007)) GlobalVariableDel(Var("owner")); if(reason!=REASON_CHARTCHANGE && reason!=REASON_PARAMETERS && PositionsTotal()>0) Tell("stopped. Open trades keep their stop loss at the broker, but nobody closes them on time"); }
void TestFaults()
  {
   static long w=0, s=0; long now=UtcNow(); if(w==0) { w=now; s=now; }
   if(TestWipeHours>0 && now-w>=TestWipeHours*3600) { w=now; ArrayResize(R,0); ArrayResize(W,0); g_nqDay=0; g_side=0; g_up=0; Rebuild(); }
   if(TestStripHours>0 && now-s>=TestStripHours*3600) { ulong t; for(int i=PositionsTotal()-1;i>=0;i--) if(MinePos(i,t) && PositionGetDouble(POSITION_SL)>0) { s=now; trade.PositionModify(t,0,PositionGetDouble(POSITION_TP)); break; } }
  }
void OnTimer()
  {
   if(!g_loaded) { if(!Known()) { Comment("EpicalOne: waiting for the broker"); return; } if(!Setup()) ExpertRemove(); return; }
   if(!Allowed()) { Bad("this is a real-money account."); ExpertRemove(); return; }
   if(!g_test && AccountInfoInteger(ACCOUNT_LOGIN)!=g_acc) { if(g_acc!=0 && AccountInfoInteger(ACCOUNT_LOGIN)!=0) { Tell("the account changed: attach the EA again"); ExpertRemove(); } return; }      // never carry limits to another account
   if(!g_test && !Owner()) { Show("another chart runs this EA"); return; } if(g_armed>0 && (long)TimeLocal()-g_armed>6) g_armed=0; static long c=0; if(UtcNow()-c>=60) { c=UtcNow(); Clocks(); }
   if(g_test) TestFaults(); Limits(); Rebuild(); Guard(); CloseAll(); if(!g_flat) Manage(); LoadNews(); if(!g_flat) Flow();
   if(Block()=="") { Retry(); Candles(); Nasdaq(); }
   Report(); Show();
  }
void OnTick() {}
//+------------------------------------------------------------------+
