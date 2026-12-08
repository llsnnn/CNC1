// 日期：2026-11-11；执行者：Codex。用独立几何期望验证控制语义。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {interpretProgram as run, defaultControllerData, macroExpression} from '../program.js';
const near = (a,b,tolerance=1e-6) => assert.ok(Math.abs(a-b)<tolerance,`${a} != ${b}`);
const good = (code,system='mill',options={}) => { const result=run(code,system,options); assert.equal(result.issue,null); return result; };

test('毫米/英寸与绝对/增量坐标',()=>{
  const r=good('G20G90G0X1Y.5\nG21G91G1X-5.4Y2.3F100');
  r.points.at(-1).p.forEach((v,i)=>near(v,[20,15,0][i]));
});
for(const [plane,code,check] of [
  [17,'G0X10Y0\nG3X0Y10I-10J0',p=>[p[0],p[1]]],
  [18,'G0Z10X0\nG3Z0X10K-10I0',p=>[p[2],p[0]]],
  [19,'G0Y10Z0\nG3Y0Z10J-10K0',p=>[p[1],p[2]]],
]) test(`G${plane} 圆弧方向/恒定半径`,()=>{
  const r=good(`G${plane}\n${code}`), arc=r.points.filter(p=>!p.rapid);
  assert.ok(arc.length>20); for(const p of arc){const [a,b]=check(p.p);near(Math.hypot(a,b),10);assert.ok(a>=-1e-6&&b>=-1e-6);}
});
test('R 正值短弧/负值长弧与顺时针',()=>{
  const short=good('G0X10Y0\nG3X0Y10R10'),long=good('G0X10Y0\nG3X0Y10R-10');
  assert.ok(long.points.length>short.points.length*2);
  const cw=good('G0X10Y0\nG2X0Y-10I-10'); assert.ok(cw.points[1].p[1]<0); near(cw.points.at(-1).p[1],-10);
});
test('IJK 整圆和螺旋终点/高度',()=>{
  const r=good('G0X10Y0Z0\nG3I-10Z-5F100');near(r.points.at(-1).p[0],10);near(r.points.at(-1).p[2],-5);
  assert.ok(r.points.some(p=>p.p[0]<-9.99));assert.ok(r.points.every(p=>p.p[2]<=0&&p.p[2]>=-5));
});
for(const code of ['G2X10Y0R1','G2X10Y0I1','G2I0J0','G2X0Y0R10','G2X10I5R5','G0G1X1','G41G2X10I5','G83Z-5R1Q0']) test(`非法几何/模态诊断：${code}`,()=>assert.ok(run(code).issue));
test('车床直径X与半径I分开解释',()=>{
  const r=good('G18G0X20Z0\nG3X0Z-10I-10K0','turn');
  for(const p of r.points) near(Math.hypot(p.p[0]/2,p.p[2]),10);
  const inc=good('G0X50Z20\nG1U-4W-10F.2','turn');assert.deepEqual(inc.points.at(-1).p,[46,0,10]);
});
test('工件G54/G55/G53改变真实刀尖位置',()=>{
  const data=defaultControllerData();data.workOffsets[54]=[10,20,30];data.workOffsets[55]=[-10,5,2];
  const r=good('G54G0X1Y2Z3\nG55X1Y2Z3\nG53G0X0Y0Z50','mill',{data});
  assert.deepEqual(r.points.map(p=>p.p),[[11,22,33],[-9,7,5],[0,0,50]]);
});
test('刀长几何/磨损与实际刀长区分',()=>{
  const data=defaultControllerData();Object.assign(data.tools[1],{length:100,lengthWear:.2,physicalLength:100});
  const r=good('G43H1G0Z5\nG44Z5\nG49Z5','mill',{data});
  near(r.points[0].p[2],5.2);near(r.points[0].machine[2],105.2);near(r.points[1].p[2],-195.2);near(r.points[2].p[2],-95);
});
test('车刀T0101几何/磨损实际驱动轴',()=>{
  const data=defaultControllerData('turn');Object.assign(data.tools[1],{geometryX:2,wearX:.1,geometryZ:3,wearZ:.2,physicalX:2,physicalZ:3});
  const r=good('T0101G0X40Z-10','turn',{data});near(r.points.at(-1).p[0],40.1);near(r.points.at(-1).p[2],-9.8);
});
test('G41/G42直线拐角求交且Z向移动维持补偿',()=>{
  for(const [g,sign] of [[41,1],[42,-1]]) {
    const data=defaultControllerData();data.tools[1].radius=2;
    const r=good(`G0X-10Y0\nG${g}G1X0Y0D1F100\nX20\nY20\nZ-5\nG40X30Y30`, 'mill',{data});
    near(r.points[2].p[0],20-sign*2);near(r.points[2].p[1],sign*2);near(r.points[4].p[0],r.points[3].p[0]);near(r.points[4].p[1],r.points[3].p[1]);
  }
});
test('刀补圆弧半径及引入/取消',()=>{
  const data=defaultControllerData();data.tools[1].radius=2;
  const r=good('G0X20Y-10\nG41G1X10Y0D1F100\nG3X0Y10I-10\nG1X-10Y10\nG40X-20Y10','mill',{data});
  for(const p of r.points.filter(p=>p.line===2)) near(Math.hypot(p.p[0],p.p[1]),8);
  assert.deepEqual(r.points.at(-1).p,[-20,10,0]);
});
test('宏角度函数/舍入/间接变量/逻辑',()=>{
  near(macroExpression('SIN[30]+COS[60]+TAN[45]'),2);near(macroExpression('ATAN[1]/[1]'),45);
  assert.equal(macroExpression('ROUND[-1.6]+FIX[-1.2]+FUP[1.2]'),-1);
  assert.equal(macroExpression('#[#1+1]*2',{1:100,101:7}),14);
  assert.equal(macroExpression('[2GT1]AND[3LE3]'),1);
  assert.equal(macroExpression('[2AND1]OR[3XOR1]'),2);
  assert.equal(macroExpression('FUP[-1.2]'),-2);
});
test('WHILE/IF/GOTO按执行次序保留同一源行的多次块',()=>{
  const r=good('#1=1\nWHILE[#1LE3]DO1\nG1X[#1*10]F100\n#1=#1+1\nEND1\nIF[#1EQ4]GOTO50\nX999\nN50G0Z5');
  assert.deepEqual(r.points.map(p=>p.p[0]),[10,20,30,30]);assert.equal(r.variables[1],4);
  assert.deepEqual(r.points.slice(0,3).map(p=>p.line),[2,2,2]);assert.equal(new Set(r.points.map(p=>p.block)).size,4);
});
test('M98重复与G65局部变量栈恢复',()=>{
  const r=good('O1\n#1=77\nG0X0\nM98P200L3\nG65P300A5\nG90G1X#1\nM30\nO200\nG91G1X1F100\nM99\nO300\nG90G0X#1\nM99');
  assert.deepEqual(r.points.map(p=>p.p[0]),[0,1,2,3,5,77]);assert.equal(r.variables[1],77);
});
test('宏错误、零除、未配对循环与执行步数超限不产生残缺轨迹',()=>{
  for(const code of ['#0=1','G1X[1/0]','WHILE[1]DO1\nG0X1','END1','GOTO999','WHILE[1]DO1\n#1=#1+1\nEND1','#3000=7']) {const r=run(code,'mill',{maxSteps:50});assert.ok(r.issue,code);assert.equal(r.points.length,0);}
});
test('G10 L2/L20与系统偏置变量写入',()=>{
  const r=good('G10L2P1X10Y20Z30\nG54G0X0Y0Z0\n#5221=50\nG0X1\nG10L20P1Z5\nZ0');
  assert.deepEqual(r.points[0].p,[10,20,30]);near(r.points[1].p[0],51);near(r.points.at(-1).p[2],25);
});
test('G81/G82/G83的R平面、啄钻深度与G98/G99返回',()=>{
  for(const g of [81,82,83]) {
    const r=good(`G0Z10\nG99G${g}X5Y2Z-7R2Q3P500F100\nX10\nG80`);
    near(r.points.at(-1).p[2],2);assert.ok(r.points.some(p=>!p.rapid&&p.p[2]===-7));
    if(g===83) assert.deepEqual(r.points.filter(p=>p.line===1&&!p.rapid).map(p=>p.p[2]),[-1,-4,-7]);
    if(g===82) assert.ok(r.points.some(p=>p.noCut&&p.duration===.5));
  }
  near(good('G0Z10\nG98G81X1Z-5R2F100').points.at(-1).p[2],10);
});
test('G51/G68组合圆弧保持旋转/缩放后的几何',()=>{
  const r=good('G51X0Y0Z0P2\nG68X0Y0R90\nG0X10Y0\nG3X0Y10I-10\nG69\nG50');
  near(r.points[0].p[0],0);near(r.points[0].p[1],20);near(r.points.at(-1).p[0],-20);near(r.points.at(-1).p[1],0);
});
test('按长度/F生成时长，圆弧离散不改变总时间',()=>{
  near(good('G1X100F100').totalSeconds,60);
  const r=good('G0X10Y0\nG3X0Y10I-10F60');near(r.points.slice(1).reduce((s,p)=>s+p.duration,0),Math.PI*5,.002);
});
test('跳段在宏/模态处理前应用',()=>{
  const r=good('/#1=99\n/G91\nG0X#1\nG0X10','mill',{blockSkip:true,variables:{1:2}});assert.deepEqual(r.points.map(p=>p.p[0]),[2,10]);
});
test('参考G41/G42/G81/G82/G83样例可解释',()=>{
  for(const name of ['G41.cnc','G42.cnc','G81.cnc','G82.cnc','G83.cnc']) {const source=readFileSync(new URL(`../assets/reference_programs/${name}`,import.meta.url),'utf8');assert.ok(good(source).points.length>10);}
});
test('参考O9012宏按1..10层展开',()=>{
  const source=readFileSync(new URL('../assets/reference_programs/O9012.cnc',import.meta.url),'utf8');
  const r=good(source,'mill',{variables:{1:1,2:1,3:0,4:20,5:45,6:0}});near(r.variables[1],11);near(r.variables[6],10);assert.ok(r.points.some(p=>p.p[2]===-10));
});
test('空变量与数值零不同，直接空地址忽略但表达式按零运算',()=>{
  assert.equal(macroExpression('#100EQ#0',{}),1);assert.equal(macroExpression('#100EQ#0',{100:0}),0);
  const r=good('G0X10\nX#0\n#100=#0\nX#100\nX[#100+2]');assert.deepEqual(r.points.map(p=>p.p[0]),[10,2]);
});
test('H/D补偿号400、G45–G48与补偿系统变量',()=>{
  const r=good('#11400=20\n#13400=2\nG43H400G0Z5\nG45G1X10D400F100\nG46X20\nG47X30\nG48X40');
  assert.equal(r.points[0].machine[2],25);assert.deepEqual(r.points.slice(1).map(p=>p.p[0]),[12,18,34,36]);
});
test('G71 I型分层粗车与G70精车返回起点',()=>{
  const code='G0X60Z2\nG71U2R.5\nG71P10Q30U.4W.2F.2\nN10G0X20\nN20G1Z-10\nN30X40Z-20\nG70P10Q30\nM30';
  const r=good(code,'turn'),rough=r.points.filter(p=>p.line===2&&!p.rapid);
  assert.equal(rough.length,10);assert.deepEqual(rough.map(p=>p.p[0]),[56,52,48,44,40,36,32,28,24,20.4]);
  const finish=r.points.filter(p=>p.line===6);assert.ok(finish.some(p=>p.p[0]===40&&p.p[2]===-20));assert.deepEqual(r.points.at(-1).p,[60,0,2]);
});
test('G76螺纹分层/精修按螺距同步进给并返回',()=>{
  const r=good('G97S500M3\nG0X22Z2\nG76P020060Q100R.05\nG76X18Z-20P1000Q400F2','turn');
  const cuts=r.points.filter(p=>p.threading);assert.ok(cuts.length>=3);assert.ok(cuts.every(p=>p.modal.feedMode===99));near(cuts.at(-1).p[0],18);near(cuts.at(-1).p[2],-20);assert.deepEqual(r.points.at(-1).p,[22,0,2]);
});
test('G74/G75端面与径向啄进切槽',()=>{
  for(const [g,code,axis] of [[74,'G74Z-10Q3000',2],[75,'G75X30P2000',0]]){
    const r=good(`G0X50Z0\nG${g}R.5\n${code}F.2`,'turn');assert.ok(r.points.filter(p=>!p.rapid).length>=4);assert.deepEqual(r.points.at(-1).p,[50,0,0]);assert.ok(r.points.some(p=>!p.rapid&&p.p[axis]===(g===74?-10:30)));
  }
});
test('G65的F/S/T地址仅传给宏变量，不改变主程序模态',()=>{
  const r=good('O1\nF100S800\nG65P10F200S500T3\nG1X10\nM30\nO10\n#100=#9\n#101=#19\n#102=#20\nM99');
  assert.equal(r.variables[100],200);assert.equal(r.variables[101],500);assert.equal(r.variables[102],3);
  assert.equal(r.modal.feed,100);assert.equal(r.modal.rpm,800);assert.equal(r.modal.tool,1);
});
test('分别限定0iM/0iT指令组，不把异系统循环当成普通移动',()=>{
  for(const [code,system]of [['G76X1Z2P1Q1F1','mill'],['G81X1Z-2R1','turn'],['G43H1Z1','turn']])assert.ok(run(code,system).issue);
});
test('参考G51调用O9000完成两次缩放轮廓',()=>{
  const read=name=>readFileSync(new URL('../assets/reference_programs/'+name,import.meta.url),'utf8');
  const r=good(read('G51.cnc'),'mill',{programs:{O9000:read('O9000.CNC')}});assert.ok(r.points.length>15);assert.equal(r.modal.scale,1);
});

test('G66定位后调用、G67取消且宏内移动不递归触发',()=>{
  const r=good('O1\n#1=77\nG66P200A3\nG0X10\nX20\nG67\nX30\nM30\nO200\n#100=#100+1\nG91G0Z#1\nG90\nM99');
  assert.equal(r.variables[100],2);assert.equal(r.variables[1],77);
  assert.deepEqual(r.points.map(p=>p.p),[[10,0,0],[10,0,3],[20,0,3],[20,0,6],[30,0,6]]);
  assert.equal(r.modal.modalMacro,null);
});

test('G66重复次数、跨MDI调用模态与取消',()=>{
  const setup=good('G66P200L2A4','mill',{programs:{O200:'O200\n#100=#100+#1\nM99'}});
  assert.equal(setup.variables[100],undefined);
  const r=good('G0X10\nX20','mill',{data:setup.data,modal:setup.modal,programs:{O200:'O200\n#100=#100+#1\nM99'}});
  assert.equal(r.variables[100],16);
  assert.ok(run('G66P1L1.5\nM30\nO1\nM99').issue);
});

test('G65/G66重复IJK按参数指定II映射至局部变量',()=>{
  for(const call of ['G65P200I1J2K3I4J5K6','G66P200I1J2K3I4J5K6\nG0X10']) {
    const r=good('O1\n'+call+'\nM30\nO200\n#100=#4*10000+#7*1000+#8*100+#9*10+#5\nM99');
    assert.equal(r.variables[100],14562);
  }
  assert.ok(run('G65P200I1I2D3\nM30\nO200\nM99').issue);
  assert.ok(run('G2X1I1I2').issue);
});

test('预选刀具也校验刀位范围，避免M6后无对应装配',()=>{
  for(const n of [0,33,-1,1.5])assert.ok(run(`T${n}\nM6`).issue);
  assert.equal(good('T32\nM6').modal.tool,32);
});

test('G53单轴机械定位不改变其他轴且绕过工件缩放旋转',()=>{
  const data=defaultControllerData();data.workOffsets[54]=[10,20,30];data.tools[1].physicalLength=20;data.tools[1].length=20;
  const r=good('G43H1G0X5Y6Z7\nG51X0Y0P2\nG68X0Y0R90\nG53G0X0\nG53Z50','mill',{data});
  assert.deepEqual(r.points[1].machine,[0,26,57]);assert.deepEqual(r.points[2].machine,[0,26,50]);
  assert.ok(run('G91G53G0X1').issue);assert.ok(run('G53G2X1I.5').issue);
});
