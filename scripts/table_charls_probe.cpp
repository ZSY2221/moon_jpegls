#include <charls/jpegls_decoder.hpp>
#include <fstream>
#include <iostream>
#include <iterator>
#include <stdexcept>
#include <string>
#include <vector>

int main(int argc, char** argv) {
    if (argc != 3) return 64;
    try {
        std::ifstream input(argv[1], std::ios::binary);
        if (!input) throw std::runtime_error("Cannot open table stream");
        const std::vector<unsigned char> wire(std::istreambuf_iterator<char>{input}, {});
        const charls::jpegls_decoder reader{wire, true};
        if (reader.compressed_data_format() != charls::compressed_data_format::abbreviated_table_specification ||
            reader.get_destination_size() != 0) {
            throw std::runtime_error("Expected a table-specification stream with zero image output");
        }
        const auto p = reader.preset_coding_parameters();
        std::cout << "{\"rawPreset\":{\"maxval\":" << p.maximum_sample_value << ",\"t1\":" << p.threshold1
                  << ",\"t2\":" << p.threshold2 << ",\"t3\":" << p.threshold3 << ",\"reset\":" << p.reset_value
                  << "},\"tables\":[";
        for (int i = 0; i < reader.mapping_table_count(); ++i) {
            const auto info = reader.get_mapping_table_info(i);
            std::vector<unsigned char> data(info.data_size);
            reader.get_mapping_table_data(i, data.data(), data.size());
            const auto filename = std::string(argv[2]) + "." + std::to_string(info.table_id) + ".bin";
            std::ofstream output(filename, std::ios::binary);
            output.write(reinterpret_cast<const char*>(data.data()), static_cast<std::streamsize>(data.size()));
            if (!output) throw std::runtime_error("Cannot save reference table");
            if (i != 0) std::cout << ',';
            std::cout << "{\"id\":" << info.table_id << ",\"entryBytes\":" << info.entry_size
                      << ",\"entryCount\":" << info.data_size / info.entry_size << '}';
        }
        std::cout << "]}\n";
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
