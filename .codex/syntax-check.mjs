import {createNumericScope,takeStatement,numericValue} from '../sinumerik-syntax.js';
const s=createNumericScope();
for (const line of ['DEF REAL A[3,2]','A[1,0]=2.5','A[2,1]=A[1,0]+1','DEF INT I=2','DEF STRING[16] MSGTXT','MSGTXT="OK"','DEF CHAR C','C="X"','DEF REAL $P_TOOLNO','$P_TOOLNO=7']) { try { console.log(line,takeStatement(line,s),Object.keys(s).sort()) } catch(e){ console.log('ERR',line,e.message) } }
console.log('array',numericValue('A[2,1]+$P_TOOLNO',s));
