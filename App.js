import React, { useState, useEffect } from 'react';
import { StyleSheet, Text, View, TextInput, TouchableOpacity, FlatList, Alert, Platform, Modal, ScrollView, ActivityIndicator } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import * as DocumentPicker from 'expo-document-picker';
import { Picker } from '@react-native-picker/picker';
import { Audio } from 'expo-av';
import { GoogleGenerativeAI } from '@google/generative-ai';
import Papa from 'papaparse';
import * as XLSX from 'xlsx';

const generateId = () => Math.random().toString(36).substring(2, 9);

export default function App() {
  const [currentClass, setCurrentClass] = useState('10A');
  const [transactions, setTransactions] = useState([]);
  
  // Audio state
  const [recording, setRecording] = useState(null);
  const [isRecording, setIsRecording] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);

  // Settings State
  const [showSettings, setShowSettings] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [selectedModel, setSelectedModel] = useState('gemini-1.5-flash');
  const [rosters, setRosters] = useState({}); // { "10A": ["Boopesh", "Karthiga"], ... }

  useEffect(() => {
    loadData();
  }, []);

  const loadData = async () => {
    try {
      const storedTx = await AsyncStorage.getItem('@transactions');
      if (storedTx) setTransactions(JSON.parse(storedTx));
      
      const storedKey = await AsyncStorage.getItem('@geminiApiKey');
      if (storedKey) setApiKey(storedKey);
      
      const storedModel = await AsyncStorage.getItem('@geminiModel');
      if (storedModel) setSelectedModel(storedModel);
      
      const storedRosters = await AsyncStorage.getItem('@rosters');
      if (storedRosters) setRosters(JSON.parse(storedRosters));
    } catch (e) {
      console.error('Failed to load data', e);
    }
  };

  const saveTransactions = async (newTransactions) => {
    try {
      await AsyncStorage.setItem('@transactions', JSON.stringify(newTransactions));
      setTransactions(newTransactions);
    } catch (e) {
      console.error('Failed to save transactions', e);
    }
  };

  const saveSettings = async () => {
    await AsyncStorage.setItem('@geminiApiKey', apiKey);
    await AsyncStorage.setItem('@geminiModel', selectedModel);
    setShowSettings(false);
  };

  const handleUploadCSV = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ['text/csv', 'application/vnd.ms-excel'],
        copyToCacheDirectory: true,
      });

      if (result.canceled) return;

      const fileUri = result.assets[0].uri;
      const fileContent = await FileSystem.readAsStringAsync(fileUri);
      
      Papa.parse(fileContent, {
        complete: async (results) => {
          const newRosters = { ...rosters };
          // Assume format: Row 1 is a class (e.g. 10A, Rahul, Karthiga, ...)
          // or Column 1 is Class, Column 2 is Name. 
          // Let's assume each row is: ClassName, Student1, Student2, Student3...
          results.data.forEach(row => {
            if (row && row.length > 0) {
              const className = row[0].trim();
              if (className) {
                const students = row.slice(1).map(s => s.trim()).filter(s => s);
                if (students.length > 0) {
                  newRosters[className] = students;
                }
              }
            }
          });
          
          setRosters(newRosters);
          await AsyncStorage.setItem('@rosters', JSON.stringify(newRosters));
          Alert.alert("Success", "Roster CSV Loaded!");
        },
        error: (error) => {
          Alert.alert("CSV Error", error.message);
        }
      });
    } catch (err) {
      console.error(err);
      Alert.alert("Error", "Failed to read CSV file.");
    }
  };

  const startRecording = async () => {
    if (!apiKey) {
      Alert.alert("API Key Required", "Please open Settings and enter your Gemini API Key first.");
      return;
    }

    try {
      const permission = await Audio.requestPermissionsAsync();
      if (permission.status !== 'granted') {
        Alert.alert('Permission Denied', 'Microphone access is required.');
        return;
      }
      
      await Audio.setAudioModeAsync({
        allowsRecordingIOS: true,
        playsInSilentModeIOS: true,
      });

      const { recording } = await Audio.Recording.createAsync(
        Audio.RecordingOptionsPresets.HIGH_QUALITY
      );
      
      setRecording(recording);
      setIsRecording(true);
    } catch (err) {
      console.error('Failed to start recording', err);
      Alert.alert('Error', 'Failed to start recording.');
    }
  };

  const stopRecordingAndProcess = async () => {
    if (!recording) return;

    setIsRecording(false);
    setIsProcessing(true);
    
    try {
      await recording.stopAndUnloadAsync();
      const uri = recording.getURI();
      setRecording(null);

      // Convert Audio to Base64
      const base64Audio = await FileSystem.readAsStringAsync(uri, {
        encoding: FileSystem.EncodingType.Base64,
      });

      // Send to Gemini
      const genAI = new GoogleGenerativeAI(apiKey);
      const model = genAI.getGenerativeModel({ model: selectedModel });

      const rosterText = rosters[currentClass] 
        ? `The valid student roster for this class is: ${rosters[currentClass].join(', ')}.` 
        : 'No roster provided. Guess the spelling.';

      const prompt = `You are a data extraction tool for a teacher in a classroom.
The teacher is verbally assigning points to students.
The audio may contain background noise or Tanglish (Tamil + English).
The current class is: ${currentClass}.
${rosterText}
Extract the points and the exact student name from this audio file. The teacher might assign points to multiple students in the same clip (e.g. "5 points to rahul, 10 to karthiga").
Respond ONLY with a JSON array of objects in this exact format, with no markdown formatting or extra text:
[
  {"student": "Student Name", "points": 10}
]`;

      const result = await model.generateContent([
        prompt,
        {
          inlineData: {
            mimeType: "audio/m4a", // Expo AV high quality default is m4a
            data: base64Audio
          }
        }
      ]);

      const responseText = result.response.text();
      // Clean up the JSON response just in case
      const jsonString = responseText.replace(/```json/gi, '').replace(/```/gi, '').trim();
      const extractedData = JSON.parse(jsonString);

      if (Array.isArray(extractedData) && extractedData.length > 0) {
        let newTx = [];
        extractedData.forEach(item => {
          if (item.student && item.points !== undefined) {
            newTx.push({
              id: generateId(),
              className: currentClass,
              studentName: item.student,
              points: parseInt(item.points, 10),
              timestamp: new Date().toISOString(),
            });
          }
        });

        if (newTx.length > 0) {
          saveTransactions([...transactions, ...newTx]);
          Alert.alert("Points Awarded!", newTx.map(t => `${t.points} -> ${t.studentName}`).join('\n'));
        } else {
           Alert.alert("No Data", "Gemini could not find any valid points assignments.");
        }
      } else {
        Alert.alert("No Data", "Gemini could not extract any points from the audio.");
      }

    } catch (err) {
      console.error(err);
      Alert.alert('Processing Error', err.message || 'Failed to process audio with Gemini.');
    } finally {
      setIsProcessing(false);
    }
  };

  const exportToExcel = async () => {
    if (transactions.length === 0) {
      Alert.alert("No Data", "There are no transactions to export.");
      return;
    }

    try {
      const grouped = transactions.reduce((acc, tx) => {
        if (!acc[tx.className]) acc[tx.className] = [];
        acc[tx.className].push({
          Student: tx.studentName,
          Points: tx.points,
          Time: new Date(tx.timestamp).toLocaleString(),
        });
        return acc;
      }, {});

      const wb = XLSX.utils.book_new();

      Object.keys(grouped).forEach(className => {
        const ws = XLSX.utils.json_to_sheet(grouped[className]);
        XLSX.utils.book_append_sheet(wb, ws, className);
      });

      if (Platform.OS === 'web') {
        XLSX.writeFile(wb, 'ClassPoints.xlsx');
      } else {
        const wbout = XLSX.write(wb, { type: 'base64', bookType: 'xlsx' });
        const uri = FileSystem.cacheDirectory + 'ClassPoints.xlsx';
        
        await FileSystem.writeAsStringAsync(uri, wbout, {
          encoding: FileSystem.EncodingType.Base64
        });

        await Sharing.shareAsync(uri, {
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          dialogTitle: 'Export Class Points',
          UTI: 'com.microsoft.excel.xls'
        });
      }
    } catch (e) {
      console.error(e);
      Alert.alert("Export Error", "Failed to generate Excel file.");
    }
  };

  const clearData = () => {
    Alert.alert("Clear Data", "Are you sure you want to delete all records?", [
      { text: "Cancel", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: () => saveTransactions([]) }
    ]);
  };

  return (
    <View style={styles.container}>
      <View style={styles.headerRow}>
        <Text style={styles.header}>Classroom Tracker</Text>
        <TouchableOpacity onPress={() => setShowSettings(true)} style={styles.settingsIcon}>
          <Text style={styles.settingsIconText}>⚙️</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.inputContainer}>
        <Text style={styles.label}>Current Class:</Text>
        <TextInput 
          style={styles.input} 
          value={currentClass} 
          onChangeText={setCurrentClass} 
          placeholder="e.g. 10A"
        />
      </View>
      
      {rosters[currentClass] ? (
        <Text style={styles.rosterStatus}>✅ Roster Loaded ({rosters[currentClass].length} students)</Text>
      ) : (
        <Text style={styles.rosterStatus}>⚠️ No Roster (Gemini will guess spelling)</Text>
      )}

      {isProcessing ? (
        <View style={styles.processingContainer}>
          <ActivityIndicator size="large" color="#007AFF" />
          <Text style={styles.processingText}>Gemini is analyzing audio...</Text>
        </View>
      ) : (
        <TouchableOpacity 
          style={[styles.micButton, isRecording ? styles.micButtonActive : null]} 
          onPressIn={startRecording}
          onPressOut={stopRecordingAndProcess}
          activeOpacity={0.7}
        >
          <Text style={styles.micButtonText}>
            {isRecording ? "Listening... (Release to Process)" : "Hold to Speak"}
          </Text>
        </TouchableOpacity>
      )}

      <Text style={styles.subHeader}>Recent Transactions</Text>
      <FlatList 
        data={transactions.slice().reverse()}
        keyExtractor={item => item.id}
        renderItem={({ item }) => (
          <View style={styles.txRow}>
            <Text style={styles.txClass}>{item.className}</Text>
            <Text style={styles.txName}>{item.studentName}</Text>
            <Text style={styles.txPoints}>{item.points} pts</Text>
          </View>
        )}
        ListEmptyComponent={<Text style={styles.emptyText}>No points awarded yet.</Text>}
      />

      <View style={styles.footer}>
        <TouchableOpacity style={styles.exportButton} onPress={exportToExcel}>
          <Text style={styles.exportButtonText}>Export to Excel</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.clearButton} onPress={clearData}>
          <Text style={styles.clearButtonText}>Clear</Text>
        </TouchableOpacity>
      </View>

      {/* Settings Modal */}
      <Modal visible={showSettings} animationType="slide" presentationStyle="pageSheet">
        <View style={styles.modalContainer}>
          <Text style={styles.modalHeader}>Settings</Text>
          
          <Text style={styles.label}>Gemini API Key:</Text>
          <TextInput 
            style={styles.inputField} 
            value={apiKey} 
            onChangeText={setApiKey} 
            placeholder="AIzaSy..."
            secureTextEntry
          />

          <Text style={styles.label}>AI Model:</Text>
          <View style={styles.pickerContainer}>
            <Picker
              selectedValue={selectedModel}
              onValueChange={(itemValue) => setSelectedModel(itemValue)}
            >
              <Picker.Item label="Gemini 1.5 Flash (Fast)" value="gemini-1.5-flash" />
              <Picker.Item label="Gemini 1.5 Pro (Accurate)" value="gemini-1.5-pro" />
              <Picker.Item label="Gemini 2.5 Pro (Beta)" value="gemini-2.5-pro" />
            </Picker>
          </View>

          <Text style={styles.label}>Class Rosters (CSV):</Text>
          <Text style={styles.helpText}>Format: Row 1 is Class Name, Row 2 is Student 1, Row 3 is Student 2... Or horizontally: ClassName, Student1, Student2...</Text>
          <TouchableOpacity style={styles.uploadButton} onPress={handleUploadCSV}>
            <Text style={styles.uploadButtonText}>Upload CSV Roster</Text>
          </TouchableOpacity>
          
          <ScrollView style={styles.rosterList}>
            {Object.keys(rosters).map(cls => (
              <Text key={cls} style={styles.rosterItem}>• {cls}: {rosters[cls].length} students</Text>
            ))}
          </ScrollView>

          <TouchableOpacity style={styles.saveSettingsButton} onPress={saveSettings}>
            <Text style={styles.saveSettingsButtonText}>Save & Close</Text>
          </TouchableOpacity>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f5f5f5', paddingTop: 60, paddingHorizontal: 20 },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 },
  header: { fontSize: 28, fontWeight: 'bold', color: '#333' },
  settingsIcon: { padding: 5 },
  settingsIconText: { fontSize: 24 },
  inputContainer: { flexDirection: 'row', alignItems: 'center', backgroundColor: 'white', padding: 15, borderRadius: 10, marginBottom: 5 },
  label: { fontSize: 16, fontWeight: '600', marginRight: 10, color: '#555', marginTop: 10 },
  input: { flex: 1, fontSize: 18, borderBottomWidth: 1, borderBottomColor: '#ccc', paddingVertical: 5 },
  rosterStatus: { fontSize: 12, color: '#666', textAlign: 'center', marginBottom: 15 },
  micButton: { backgroundColor: '#007AFF', paddingVertical: 25, borderRadius: 15, alignItems: 'center', marginBottom: 10, elevation: 3 },
  micButtonActive: { backgroundColor: '#FF3B30' },
  micButtonText: { color: 'white', fontSize: 20, fontWeight: 'bold' },
  processingContainer: { paddingVertical: 20, alignItems: 'center', marginBottom: 10 },
  processingText: { marginTop: 10, color: '#007AFF', fontWeight: 'bold' },
  subHeader: { fontSize: 20, fontWeight: '600', marginTop: 10, marginBottom: 10, color: '#333' },
  txRow: { flexDirection: 'row', backgroundColor: 'white', padding: 15, borderRadius: 8, marginBottom: 8, justifyContent: 'space-between', elevation: 2 },
  txClass: { fontWeight: 'bold', color: '#007AFF', width: 50 },
  txName: { flex: 1, fontSize: 16 },
  txPoints: { fontWeight: 'bold', fontSize: 16, color: '#34C759' },
  emptyText: { textAlign: 'center', color: '#999', marginTop: 20 },
  footer: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 10, marginBottom: 30 },
  exportButton: { flex: 3, backgroundColor: '#34C759', padding: 15, borderRadius: 10, marginRight: 10, alignItems: 'center' },
  exportButtonText: { color: 'white', fontWeight: 'bold', fontSize: 16 },
  clearButton: { flex: 1, backgroundColor: '#FF3B30', padding: 15, borderRadius: 10, alignItems: 'center' },
  clearButtonText: { color: 'white', fontWeight: 'bold', fontSize: 16 },
  
  // Modal Styles
  modalContainer: { flex: 1, padding: 30, backgroundColor: '#f5f5f5' },
  modalHeader: { fontSize: 28, fontWeight: 'bold', marginBottom: 20, textAlign: 'center' },
  inputField: { backgroundColor: 'white', padding: 15, borderRadius: 10, fontSize: 16, marginTop: 5, marginBottom: 15, borderWidth: 1, borderColor: '#ddd' },
  pickerContainer: { backgroundColor: 'white', borderRadius: 10, borderWidth: 1, borderColor: '#ddd', marginTop: 5, marginBottom: 15 },
  helpText: { fontSize: 12, color: '#666', marginTop: 5, marginBottom: 10 },
  uploadButton: { backgroundColor: '#007AFF', padding: 15, borderRadius: 10, alignItems: 'center', marginBottom: 10 },
  uploadButtonText: { color: 'white', fontWeight: 'bold', fontSize: 16 },
  rosterList: { flex: 1, backgroundColor: '#fff', borderRadius: 10, padding: 10, marginBottom: 20, borderWidth: 1, borderColor: '#ddd' },
  rosterItem: { fontSize: 14, color: '#333', marginBottom: 5 },
  saveSettingsButton: { backgroundColor: '#34C759', padding: 20, borderRadius: 10, alignItems: 'center' },
  saveSettingsButtonText: { color: 'white', fontWeight: 'bold', fontSize: 18 }
});
