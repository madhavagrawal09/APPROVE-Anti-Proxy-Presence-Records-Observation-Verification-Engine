import React, {useCallback, useEffect, useRef, useState} from 'react';
import {ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import {SignInRequired, studentApi, type AttendanceTotals, type Auth, type SemesterReport} from './api';
import {customRange, recentRange, type AttendanceRange} from './attendanceRange';

const ink = '#15283C', muted = '#425D72', primary = '#23559F', missed = '#BAC8D8',
  good = '#17694F', warn = '#825011', line = '#D4DFE9';
type Filter = 'semester' | 7 | 15 | 30 | 'custom';
const filters: {id: Filter; title: string}[] = [
  {id:'semester',title:'Full semester'}, {id:7,title:'7 days'}, {id:15,title:'15 days'},
  {id:30,title:'30 days'}, {id:'custom',title:'Custom'},
];
type Selection = { filter: Filter; range?: AttendanceRange; reports: SemesterReport[] };
const formatDate = (date: string) => new Date(date + 'T00:00:00Z').toLocaleDateString('en-IN',
  { day:'numeric',month:'short',year:'numeric',timeZone:'UTC' });
const countText = (row: AttendanceTotals) => `${row.present} present · ${row.absent} absent · ${row.pending} pending`;
const percentageText = (percent: number) => String(percent) + '%';
const belowGuide = (row: AttendanceTotals) =>
  row.present + row.absent > 0 && row.present * 4 < (row.present + row.absent) * 3;

function Chip({label, selected = false, disabled = false, onPress}: {
  label: string; selected?: boolean; disabled?: boolean; onPress: () => void;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{selected,disabled}}
    disabled={disabled} onPress={onPress}
    style={({pressed})=>[s.chip,selected&&s.activeChip,(pressed||disabled)&&s.dim]}>
    <Text style={[s.chipText,selected&&s.activeText]}>{label}</Text>
  </Pressable>;
}

const ticks = Array.from({length:90},(_,i)=>{
  const angle=i*Math.PI/45-Math.PI/2;
  return {left:95+86*Math.cos(angle)-4.1,top:95+86*Math.sin(angle)-7,
    transform:[{rotate:`${i*4}deg`}]};
});
function AttendanceRing({row}: {row: AttendanceTotals}) {
  const decided = row.present + row.absent;
  const filled = decided ? Math.round(row.present / decided * ticks.length) : 0;
  return <View accessible accessibilityLabel={row.percentage === null ? 'No decided sessions' :
      percentageText(row.percentage) + ' attendance'} style={s.ring}>
    <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={s.ringCenter}>
      {ticks.map((style,i)=><View key={i} style={[s.tick,style,{backgroundColor:!decided ? '#E0E8F0' :
        i < filled ? primary : missed}]}/>)}
      {row.percentage === null ? <Text style={s.undecided}>No decided sessions</Text> :
        <Text style={s.ringNumber}>{percentageText(row.percentage)}</Text>}
      <Text style={s.ringLabel}>ATTENDANCE</Text>
    </View>
  </View>;
}

export function AttendanceReport({base,auth,expire,onBack}: {
  base: string; auth: Auth; expire: (text: string) => void; onBack: () => void;
}) {
  const [terms, setTerms] = useState<SemesterReport[]>([]);
  const [semesterId,setSemesterId] = useState<number>();
  const [selection,setSelection] = useState<Selection>({filter:'semester',reports:[]});
  const [custom,setCustom] = useState(false);
  const [from,setFrom] = useState(''), [to,setTo] = useState('');
  const [loading,setLoading] = useState(true), [error,setError] = useState('');
  const generation = useRef(0);
  const load = useCallback(async (filter: Filter, range?: AttendanceRange) => {
    const ticket = ++generation.current;
    setLoading(true); setError('');
    try {
      const reports = await studentApi(base).attendanceReport(auth,range);
      if(ticket !== generation.current) return;
      if (!range) {
        setTerms(reports);
        setSemesterId(current => reports.some(report=>report.semester_id===current) ? current : reports[0]?.semester_id);
      }
      setSelection({filter,range,reports});
      if(filter === 'custom') setCustom(false);
    } catch(err) {
      if(ticket !== generation.current) return;
      if(err instanceof SignInRequired) expire(err.message);
      else setError(err instanceof Error ? err.message : 'Could not load your attendance report.');
    } finally {
      if(ticket===generation.current) setLoading(false);
    }
  },[base,auth,expire]);
  useEffect(()=>{
    void load('semester');
    return ()=>{generation.current++;};
  },[load]);
  const term = terms.find(report=>report.semester_id===semesterId);
  const report = selection.reports.find(row=>row.semester_id===semesterId);
  function select(filter: Filter) {
    setError('');
    if(filter==='custom') {setCustom(true);return;}
    setCustom(false);
    void load(filter,typeof filter==='number' ? recentRange(filter) : undefined);
  }
  function applyCustom() {
    const range = customRange(from,to);
    if(!range) {setError('Enter valid dates in YYYY-MM-DD format, with the start on or before the end.');return;}
    void load('custom',range);
  }
  return <View style={s.stack}>
    <View style={s.card}>
      <View style={s.headingRow}>
        <View style={s.headingCopy}>
          <Text accessibilityRole="header" style={s.cardTitle}>Date range</Text>
          <Text style={s.copy}>{selection.range
            ? `${formatDate(selection.range.from)} – ${formatDate(selection.range.to)} (UTC)`
            : term ? `${term.academic_year} · Semester ${term.semester}` : 'Full semester'}</Text>
        </View>
        <Chip label="Refresh" disabled={loading} onPress={()=>void load(selection.filter,selection.range)}/>
      </View>
      {terms.length > 1 && <View style={s.choiceRow}>{terms.map(row=>
        <Chip key={row.semester_id} label={`${row.academic_year} · Semester ${row.semester}`}
          selected={semesterId===row.semester_id} disabled={loading} onPress={()=>setSemesterId(row.semester_id)}/>)}</View>}
      <View style={s.choiceRow}>{filters.map(({id,title})=><Chip key={id} label={title}
        selected={custom ? id==='custom' : id===selection.filter} disabled={loading} onPress={()=>select(id)}/>)}</View>
      {custom && <View style={s.custom}>
        <Text style={s.copy}>Use class start dates in UTC. Format: YYYY-MM-DD.</Text>
        <TextInput accessibilityLabel="Start date" placeholder="Start: YYYY-MM-DD" placeholderTextColor={muted}
          value={from} onChangeText={setFrom} style={s.input} autoCorrect={false} editable={!loading} maxLength={10}/>
        <TextInput accessibilityLabel="End date" placeholder="End: YYYY-MM-DD" placeholderTextColor={muted}
          value={to} onChangeText={setTo} style={s.input} autoCorrect={false} editable={!loading} maxLength={10}/>
        <Chip label="Apply dates" disabled={loading} onPress={applyCustom}/>
      </View>}
      {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
    </View>
    {loading ? <View style={s.card}><ActivityIndicator accessibilityLabel="Loading attendance report" color={primary}/></View> :
      report ? <>
        <View style={s.card}>
          <View style={s.headingRow}>
            <View style={s.headingCopy}>
              <Text accessibilityRole="header" style={s.cardTitle}>Overall attendance</Text>
              <Text style={s.copy}>{report.present + report.absent + report.pending} eligible closed classes</Text>
            </View>
            {report.percentage !== null && <Text style={[s.badge,belowGuide(report)?s.warningBadge:s.goodBadge]}>
              {belowGuide(report) ? 'Below 75%' : '75% or above'}
            </Text>}
          </View>
          <AttendanceRing row={report}/>
          <View style={s.legend}>
            <Text style={s.copy}><Text style={{color:primary}}>● </Text>Present</Text>
            <Text style={s.copy}><Text style={{color:'#76899F'}}>● </Text>Absent</Text>
          </View>
          <Text style={s.summary}>{countText(report)}</Text>
          <Text style={s.copy}>Attendance is present ÷ decided classes. Pending reviews are excluded.</Text>
        </View>
        <View style={s.card}>
          <Text accessibilityRole="header" style={s.cardTitle}>By subject</Text>
          <Text style={s.copy}>The marker is a 75% reference, not an exam eligibility decision.</Text>
          {report.subjects.map(subject => <View key={subject.subject_id} style={s.subject}>
            <View style={s.headingRow}>
              <View style={s.headingCopy}><Text style={s.label}>{subject.subject}</Text><Text style={s.copy}>{subject.code}</Text></View>
              <Text style={s.subjectNumber}>{subject.percentage === null ? '—' : percentageText(subject.percentage)}</Text>
            </View>
            <View style={s.track}>
              {subject.percentage !== null && <View style={[s.bar,{width:`${subject.percentage}%`,
                backgroundColor:belowGuide(subject)?'#AE631B':primary}]}/>}
              <View style={s.marker}/>
            </View>
            <Text style={s.copy}>{subject.present} / {subject.present+subject.absent} decided
              {subject.pending ? ` · ${subject.pending} pending` : ''}
              {belowGuide(subject) ? ' · Below 75%' : ''}
            </Text>
          </View>)}
        </View>
      </> : <View style={s.card}><Text style={s.copy}>{error && !terms.length
        ? 'No report could be loaded. Try Refresh.' : 'No closed classes for this semester and date range.'}</Text></View>}
    <Chip label="Back to check-in" onPress={onBack}/>
  </View>;
}

const s=StyleSheet.create({
  stack:{gap:12},card:{backgroundColor:'#FFF',borderColor:line,borderWidth:1,borderRadius:16,padding:16,gap:11},
  headingRow:{flexDirection:'row',alignItems:'flex-start',justifyContent:'space-between',gap:8},
  headingCopy:{flex:1,minWidth:0,gap:3},cardTitle:{color:ink,fontSize:19,fontWeight:'700'},
  label:{color:ink,fontSize:15,fontWeight:'700'},copy:{color:muted,fontSize:13,lineHeight:19},
  legend:{flexDirection:'row',justifyContent:'center',gap:14},
  summary:{color:ink,fontSize:14,fontWeight:'700',textAlign:'center'},
  choiceRow:{flexDirection:'row',gap:7,flexWrap:'wrap'},chip:{paddingHorizontal:10,paddingVertical:7,
    minHeight:44,justifyContent:'center',alignItems:'center',borderWidth:1,borderColor:'#BACBDD',borderRadius:9,backgroundColor:'#FFF'},
  chipText:{color:primary,fontSize:14,fontWeight:'600'},activeChip:{backgroundColor:primary,borderColor:primary},
  activeText:{color:'#FFF'},dim:{opacity:.66},custom:{gap:8},
  input:{borderWidth:1,borderColor:'#BACBDD',borderRadius:9,minHeight:44,paddingHorizontal:10,color:ink,fontSize:16},
  error:{color:'#89291E',fontSize:14},ring:{alignSelf:'center',width:190,height:190,marginVertical:2},
  ringCenter:{flex:1,alignItems:'center',justifyContent:'center'},tick:{position:'absolute',width:8.2,height:14,borderRadius:1},
  ringNumber:{color:ink,fontSize:36,fontWeight:'800',letterSpacing:-1.5},
  undecided:{fontSize:15,fontWeight:'700',color:muted,textAlign:'center',maxWidth:105},
  ringLabel:{fontSize:10,fontWeight:'700',letterSpacing:1.2,color:muted,marginTop:3},
  badge:{borderRadius:8,paddingHorizontal:8,paddingVertical:5,fontSize:11,fontWeight:'700',overflow:'hidden'},
  warningBadge:{backgroundColor:'#FAEDD9',color:warn},goodBadge:{backgroundColor:'#E1F2E9',color:good},
  subject:{borderTopWidth:1,borderColor:line,paddingVertical:10,gap:6},
  subjectNumber:{fontSize:17,fontWeight:'700',color:ink},track:{height:8,borderRadius:4,backgroundColor:'#E5ECF3',overflow:'hidden'},
  bar:{height:8,borderRadius:4},marker:{position:'absolute',left:'75%',top:0,bottom:0,width:2,backgroundColor:'#486279'},
});
