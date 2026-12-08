// Keep the web rehearsal's decoder local, including browsers without BarcodeDetector.
import { Asset } from 'expo-asset';
import { prepareZXingModule } from 'barcode-detector/ponyfill';
const wasm = Asset.fromModule(require('zxing-wasm/reader/zxing_reader.wasm')).uri;
prepareZXingModule({ overrides: { locateFile: () => wasm } });
